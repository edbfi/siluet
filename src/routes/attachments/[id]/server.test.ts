import { expect, test } from "bun:test";
import type { RequestEvent } from "@sveltejs/kit";
import { keyOf, type TestDoor, testDoor } from "../../../../tests/fixtures/door";
import { finished, first, hour } from "../../../../tests/fixtures/jobs";
import { attachmentId, publish, sketchRequest } from "../../../../tests/fixtures/studio";
import { admit } from "../../../lib/server/http/admission";
import { POST as DOWNLOAD } from "../../download/+server";
import { GET } from "../../media/[id]/+server";
import { POST } from "./+server";

/** Let a request in as the hooks do, and hand it to its route. */
function ask(
	{ door }: TestDoor,
	route: string,
	id: string,
	handler: (event: never) => Response | Promise<Response>,
	bearer: string,
	init: RequestInit = {},
) {
	const headers = { ...init.headers, authorization: `Bearer ${bearer}` };
	const event = {
		request: new Request(`http://127.0.0.1:3000/${id}`, { ...init, headers }),
		route: { id: route },
		params: { id },
		locals: {},
		isDataRequest: false,
	} as unknown as RequestEvent;
	return door.admit(() =>
		admit(
			event,
			() => {
				Object.assign(event.locals, { studio: door.studio });
				return handler(event as never);
			},
			door,
		),
	);
}
/** Most of the time that the studio may go unused. */
const long = hour - 1;

test("an upload is use for as long as its bytes flow, and not once it stalls", async () => {
	for (const stalls of [false, true]) {
		await using test = await testDoor();
		const { bearer } = await test.setUp();
		const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
		const page = writable.getWriter();
		const answer = ask(test, "/attachments/[id]", attachmentId(), POST, bearer, {
			method: "POST",
			headers: { "x-siluet-workspace": crypto.randomUUID() },
			body: readable,
		});
		const png = Buffer.from("89504e470d0a1a0a", "hex");
		for (const part of [png, Buffer.alloc(9), Buffer.alloc(9)]) {
			await page.write(part);
			await Bun.sleep(5);
			test.clock.now += long;
			await test.door.tick();
			expect(test.door.state).toBe("open");
		}
		if (stalls) {
			test.clock.now += 1;
			await test.door.tick();
			expect(test.door.state).toBe("locking");
			// The page hears why.
			expect((await answer).status).toBe(409);
		} else {
			await page.close();
			// These bytes are no picture that could be cleaned.
			expect((await answer).status).toBe(422);
		}
	}
});

test("an upload ends with its session, and no job starts with it", async () => {
	await using test = await testDoor();
	await test.setUp();
	const { bearer, loginId } = await test.signIn("b");
	const studio = test.studio();
	await studio.providerKeys.connect(test.provider.driver, "key-one");
	await studio.preferences.set("cleanImages", false);
	const id = attachmentId();
	const request = sketchRequest(studio, { prompt: "Waits", image_urls: [id] });
	await studio.jobs.send(request);
	const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
	const page = writable.getWriter();
	const answer = ask(test, "/attachments/[id]", id, POST, bearer, {
		method: "POST",
		headers: { "x-siluet-workspace": crypto.randomUUID() },
		body: readable,
	});
	await page.write(await Bun.file("tests/fixtures/tide-study.webp").bytes());
	await test.door.signOut(keyOf("b"), loginId);
	await page.close().catch(() => {});
	const reply = await answer;
	expect(reply.status).toBe(409);
	expect((await reply.json()).message).toContain("Your sign-in changed");
	await studio.settled();
	expect(test.door.state).toBe("open");
	expect([test.provider.uploads, test.provider.submissions]).toEqual([[], []]);
});

test("a file is use for as long as its bytes flow to someone who asked for it", async () => {
	await using test = await testDoor();
	const { bearer } = await test.setUp();
	const studio = test.studio();
	await studio.providerKeys.connect(test.provider.driver, "key-one");
	await first(studio.jobs.send(sketchRequest(studio, { prompt: "Large" })));
	await studio.settled();
	using _file = publish("/large.bin", () => new Response(new Uint8Array(9 * 1024 * 1024)));
	test.provider.tasks.set("task-1", finished(["https://files.example.com/large.bin"]));
	test.clock.now += 5000;
	await studio.settled();
	const [file] = (await studio.gallery.list()).items;
	const open = async (mark: string) => {
		const headers = { "x-siluet-automatic": mark };
		const reply = await ask(test, "/media/[id]", file?.id ?? "", GET, bearer, { headers });
		const reader = reply.body?.getReader();
		if (!reader) throw new Error("There is no file.");
		return reader;
	};
	const asked = await open("false");
	for (let part = 0; part < 3; part++) {
		await asked.read();
		await Bun.sleep(5);
		test.clock.now += long;
		await test.door.tick();
		expect(test.door.state).toBe("open");
	}
	// The page loads another by itself, while nobody takes the first one any more.
	const automatic = await open("true");
	await automatic.read();
	await Bun.sleep(5);
	test.clock.now += 1;
	await test.door.tick();
	expect(test.door.state).toBe("locking");
	await expect(asked.read().then(() => asked.read())).rejects.toThrow("The file was closed");
});

test("a ZIP is use while its bytes flow, and ends when the owner leaves", async () => {
	await using test = await testDoor();
	const { loginId, digest, bearer } = await test.setUp();
	const studio = test.studio();
	await studio.providerKeys.connect(test.provider.driver, "key-one");
	await studio.jobs.send(sketchRequest(studio, { prompt: "Two" }));
	await studio.settled();
	const large = () => new Response(new Uint8Array(5 * 1024 * 1024));
	using _one = publish("/one.bin", large);
	using _two = publish("/two.bin", large);
	const results = ["one", "two"].map((name) => `https://files.example.com/${name}.bin`);
	test.provider.tasks.set("task-1", finished(results));
	test.clock.now += 5000;
	await studio.settled();
	const ids = (await studio.gallery.list()).items.map(({ id }) => id);
	expect(ids).toHaveLength(2);
	const code = await studio.media.createCode(ids, digest, new AbortController().signal);
	const body = new URLSearchParams({ code });
	const reply = await ask(test, "/download", "", DOWNLOAD, bearer, { method: "POST", body });
	const reader = reply.body?.getReader();
	if (!reader) throw new Error("There is no ZIP.");
	for (let part = 0; part < 3; part++) {
		await reader.read();
		await Bun.sleep(5);
		test.clock.now += long;
		await test.door.tick();
		expect(test.door.state).toBe("open");
	}
	expect(await test.door.signOut(keyOf("a"), loginId)).toMatchObject({ locking: true });
	await expect(reader.read().then(() => reader.read())).rejects.toThrow("The file was closed");
});
