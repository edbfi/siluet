import { expect, test } from "bun:test";
import { cpSync, readdirSync } from "node:fs";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import {
	attachmentId,
	scriptedProvider,
	type TestStudio,
	testStart,
	testStudio,
} from "../../../../tests/fixtures/studio";
import { type Charge, ProviderError, type TaskState } from "../../core/driver";
import { DiskFull } from "../disk";
import { loadStudioPage } from "../pages";
import { parseSend } from "./jobs";

const hour = 3_600_000;
const image = await sharp({ create: { width: 40, height: 30, channels: 3, background: "teal" } })
	.png()
	.toBuffer();
const finished = (urls: string[], more: { charge?: Charge; notice?: string } = {}): TaskState => ({
	state: "finished",
	files: urls.map((url) => ({ url, expiresAt: new Date(testStart + 24 * hour) })),
	charge: { state: "settled", amount: 4, currency: "credits" },
	...more,
});
const serve = (bytes: Uint8Array | string) => () => new Response(bytes as BodyInit);
const gallery = async ({ directory }: TestStudio) =>
	(await readdir(join(directory, "gallery"))).sort();
const first = async (work: Promise<{ jobs: string[] }>) => (await work).jobs[0] ?? "";
/** Everything in the database's files, as it is on the disk. */
async function databaseBytes({ directory }: TestStudio) {
	const names = (await readdir(directory)).filter((name) => name.startsWith("studio.db"));
	expect(names.length).toBeGreaterThan(0);
	return Buffer.concat(await Promise.all(names.map((name) => readFile(join(directory, name)))));
}

test("a job goes from Send to a file in Gallery", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = await first(test.send({ prompt: "A quiet harbour", quality: "high", seed: 7 }));
	await test.studio.settled();
	expect(provider.submissions).toMatchObject([
		{ operation: "generate", model: "studio/sketch:1", input: { prompt: "A quiet harbour" } },
	]);
	expect(await test.job(id)).toMatchObject({
		state: "running",
		task: "task-1",
		actions: ["check"],
	});

	provider.tasks.set("task-1", { state: "running", progress: 40 });
	await test.after(2000);
	expect((await test.studio.jobs.activity()).items).toMatchObject([{ job: id, progress: 40 }]);

	provider.tasks.set(
		"task-1",
		finished([test.host("a", serve(image)), test.host("b", serve(image))]),
	);
	await test.after(2000);
	const job = await test.job(id);
	expect(job).toMatchObject({
		state: "done",
		charge: { state: "settled", amount: 4 },
		estimate: { known: true, amount: 4 },
		options: [
			{ label: "Quality", value: "high" },
			{ label: "Seed number", value: 7 },
		],
	});
	expect(job.links).toHaveLength(2);
	const short = id.replaceAll("-", "").slice(0, 12);
	const names = [1, 2].map((n) => `2026-01-02 studio-sketch-1 ${short} ${n}.png`);
	expect(await gallery(test)).toEqual(names);
	expect(job.files.map(({ name }) => name)).toEqual(names);

	const { items } = await test.studio.gallery.list();
	expect(items).toMatchObject([
		{ job: id, kind: "image", type: "image/png", size: image.length },
		{ job: id, kind: "image", title: "Sketch 1" },
	]);
	expect(items[0]?.preview).toBeString();
	expect((await test.studio.jobs.activity()).items).toEqual([]);
});

test("the same Send ID makes its jobs once, repeated or raced, and after they are removed", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const sendId = crypto.randomUUID();
	const press = () => test.send({ prompt: "Once" }, { sendId, jobs: 2 });
	const replies = await Promise.all([press(), press(), press()]);
	expect(new Set(replies.map(({ jobs }) => jobs.join())).size).toBe(1);
	await test.studio.settled();
	expect(await press()).toEqual(replies[0] as never);
	for (const id of replies[0]?.jobs ?? []) {
		// Both were sent at once, so either can have the first task.
		const { task = "" } = await test.job(id);
		provider.tasks.set(task, { state: "failed" });
		await test.after(2000);
		await test.studio.jobs.act(id, "remove");
	}
	expect(await press()).toEqual(replies[0] as never);
	await test.after(2000);
	expect(provider.submissions).toHaveLength(2);
	expect((await test.studio.jobs.list()).items).toEqual([]);
	expect(await readdir(join(test.directory, "requests"))).toEqual([]);
});

test("five quick Sends share one upload and wait for the rate limit", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = attachmentId();
	// Pressed before the file has even reached Siluet.
	const sends = [1, 2, 3, 4, 5].map((n) => test.send({ prompt: `Edit ${n}`, image_urls: [id] }));
	await Promise.all(sends);
	await test.studio.settled();
	expect(provider.submissions).toEqual([]);
	await test.attach(id, image);
	await test.studio.settled();
	expect(provider.uploads).toHaveLength(1);
	expect(provider.uploads[0]?.name).toMatch(/^[0-9a-f-]{36}\.png$/);
	expect(provider.submissions).toHaveLength(3);
	await test.after(999);
	expect(provider.submissions).toHaveLength(3);
	await test.after(1);
	expect(provider.submissions.map(({ input }) => input.prompt).sort()).toEqual(
		[1, 2, 3, 4, 5].map((n) => `Edit ${n}`),
	);
	for (const { input } of provider.submissions)
		expect(input.image_urls).toEqual(["https://acme.example.com/up/1"]);
	// Another job later still uses the link, although the file itself is gone.
	await test.studio.attachments.release(id);
	await test.after(10 * 60_000);
	expect(await readdir(join(test.directory, "attachments"))).toEqual([]);
	await test.send({ prompt: "Again", image_urls: [id] });
	await test.studio.settled();
	expect(provider.uploads).toHaveLength(1);
	expect(provider.submissions).toHaveLength(6);
});

test("a file deleted while its draft stayed open is asked for again, and the Send goes on", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = attachmentId();
	await test.attach(id, image);
	await test.after(8 * 24 * hour);
	expect(await readdir(join(test.directory, "attachments"))).toEqual([]);
	const sendId = crypto.randomUUID();
	const press = () => test.send({ prompt: "Later", image_urls: [id] }, { sendId });
	const reply = await press();
	expect(reply.awaited).toEqual([id]);
	// Also when the first answer was lost.
	expect(await press()).toEqual(reply);
	await test.studio.settled();
	expect(provider.submissions).toEqual([]);
	await test.attach(id, image);
	expect((await press()).awaited).toBeUndefined();
	await test.studio.settled();
	expect(provider.submissions).toHaveLength(1);
});

test("a refusal ends the job with the provider's reason, and only a rate limit sends it again", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	provider.answers.push(
		() => ({ outcome: "refused", message: "The size is not supported.", code: "bad_size" }),
		() => ({ outcome: "refused", message: "Slow down.", retryAfterMs: 7000 }),
	);
	const refused = await first(test.send({ prompt: "One" }));
	await test.studio.settled();
	const throttled = await first(test.send({ prompt: "Two" }));
	await test.studio.settled();
	expect(await test.job(refused)).toMatchObject({
		state: "failed",
		message: "The size is not supported.",
		actions: ["remove"],
	});
	expect((await test.job(throttled)).state).toBe("waiting");
	// The hold covers everything sent to this provider.
	await test.send({ prompt: "Three" });
	await test.after(6999);
	expect(provider.submissions).toHaveLength(2);
	await test.after(1);
	expect(provider.submissions).toHaveLength(4);
	await test.after(hour);
	expect(provider.submissions).toHaveLength(4);
	expect((await test.job(throttled)).state).toBe("running");
});

test("a lost reply is never sent again, by itself or after a restart", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	provider.answers.push(
		() => ({ outcome: "unknown", message: "No complete reply arrived." }),
		() => {
			throw new Error("The driver failed.");
		},
	);
	const ids = [
		await first(test.send({ prompt: "One" })),
		await first(test.send({ prompt: "Two" })),
	];
	await test.studio.settled();
	await test.after(48 * hour);
	for (const id of ids) {
		expect(await test.job(id)).toMatchObject({ state: "uncertain", actions: ["remove"] });
		await expect(test.studio.jobs.act(id, "resume")).rejects.toThrow("no longer possible");
	}
	await using restarted = await test.crash();
	await restarted.after(48 * hour);
	expect((await restarted.job(ids[0] ?? "")).state).toBe("uncertain");
	expect(provider.submissions).toHaveLength(2);
});

test("a request that provably never left is sent once the provider can be reached", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const viaNetwork = async (context: Parameters<(typeof provider.answers)[0]>[0]) => {
		try {
			await context.fetch("https://acme.example.com/generate", { method: "POST", body: "{}" });
			return { outcome: "accepted", task: "task" } as const;
		} catch {
			return { outcome: "unknown", message: "No reply." } as const;
		}
	};
	provider.answers.push(viaNetwork, viaNetwork);
	test.outside.online = false;
	const id = await first(test.send({ prompt: "Offline" }));
	await test.studio.settled();
	expect(await test.job(id)).toMatchObject({ state: "waiting", actions: ["cancel"] });
	expect((await test.job(id)).message).toContain("Nothing was sent");
	test.outside.online = true;
	await test.after(4000);
	expect((await test.job(id)).state).toBe("running");
	expect(provider.submissions).toHaveLength(2);
});

test("a driver cannot send a submission twice", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	let received = 0;
	const url = test.host("generate", () => {
		received++;
		return new Response("", { status: 500 });
	});
	provider.answers.push(async ({ fetch }) => {
		await fetch(url, { method: "POST" });
		await fetch(url, { method: "POST" });
		return { outcome: "accepted", task: "twice" };
	});
	const id = await first(test.send({ prompt: "Once" }));
	await test.studio.settled();
	expect(received).toBe(1);
	expect((await test.job(id)).state).toBe("uncertain");
});

test("an uncertain job is found by its reference, where the model has a field for one", async () => {
	const provider = scriptedProvider({ find: true });
	await using test = await testStudio(provider);
	const lost = () => ({ outcome: "unknown", message: "" }) as const;
	provider.answers.push(lost, lost);
	const id = await first(test.send({ prompt: "Find me" }, { operation: "referenced" }));
	await test.studio.settled();
	const other = await first(test.send({ prompt: "No field" }));
	await test.studio.settled();
	expect(provider.submissions[0]?.reference).toEqual({ field: "client_id", value: id });
	expect(provider.submissions[1]?.reference).toBeUndefined();
	await test.after(2000);
	expect((await test.job(id)).state).toBe("uncertain");
	provider.found = "task-found";
	await test.after(2000);
	expect(await test.job(id)).toMatchObject({ state: "running", task: "task-found" });
	expect((await test.job(other)).state).toBe("uncertain");
	expect(provider.submissions).toHaveLength(2);
});

test("a crash at any step around a submission never sends it twice", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	// Accepted by Siluet, and nothing has left yet.
	test.outside.online = false;
	provider.answers.push(async ({ fetch }) => {
		await fetch("https://acme.example.com/", {}).catch(() => {});
		return { outcome: "unknown", message: "" };
	});
	const id = await first(test.send({ prompt: "Kept" }));
	await test.studio.settled();
	const before = scriptedProvider();
	{
		await using restarted = await test.crash(before);
		await restarted.after(4000);
		expect((await restarted.job(id)).state).toBe("running");
		expect(before.submissions).toHaveLength(1);
	}

	// While the request is on its way.
	const leaving = Promise.withResolvers<void>();
	const answered = Promise.withResolvers<void>();
	provider.answers.push(async () => {
		leaving.resolve();
		await answered.promise;
		return { outcome: "accepted", task: "task-late" };
	});
	test.clock.now += 4000;
	const settled = test.studio.settled();
	await leaving.promise;
	const during = scriptedProvider();
	{
		await using restarted = await test.crash(during);
		await restarted.after(hour);
		expect((await restarted.job(id)).state).toBe("uncertain");
		expect(during.submissions).toEqual([]);
	}

	// Once the answer is recorded.
	answered.resolve();
	await settled;
	const after = scriptedProvider();
	{
		await using restarted = await test.crash(after);
		await restarted.after(2000);
		expect(await restarted.job(id)).toMatchObject({ state: "running", task: "task-late" });
		expect(after.submissions).toEqual([]);
		expect(after.checks).toEqual(["task-late"]);
	}
});

test("a restart still counts the requests that were just sent", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	await test.send({ prompt: "Batch" }, { jobs: 5 });
	await test.studio.settled();
	expect(provider.submissions).toHaveLength(3);
	const next = scriptedProvider();
	await using restarted = await test.crash(next);
	await restarted.studio.settled();
	expect(next.submissions).toEqual([]);
	await restarted.after(1000);
	expect(next.submissions).toHaveLength(2);
});

test("an unsent job can be cancelled, a sent one cannot", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const { jobs } = await test.send({ prompt: "Many" }, { jobs: 5 });
	await test.studio.settled();
	const states = await Promise.all(jobs.map(async (id) => [id, (await test.job(id)).state]));
	const waiting = states.filter(([, state]) => state === "waiting").map(([id]) => id ?? "");
	expect(waiting).toHaveLength(2);
	await test.studio.jobs.act(waiting[0] ?? "", "cancel");
	const { items } = await test.studio.jobs.activity();
	expect(items.map(({ job }) => job)).not.toContain(waiting[0] ?? "");
	const sent = states.find(([, state]) => state === "running")?.[0] ?? "";
	await expect(test.studio.jobs.act(sent, "cancel")).rejects.toThrow("no longer possible");
	await test.after(hour);
	expect(provider.submissions).toHaveLength(4);
	expect(await test.job(waiting[0] ?? "")).toMatchObject({
		state: "not-sent",
		message: "Cancelled.",
	});
});

test("a cancel at any moment either stops the request or is refused", async () => {
	const provider = scriptedProvider();
	provider.driver.limits.submit = { count: 1000, perMs: 1000 };
	await using test = await testStudio(provider);
	const outcomes = new Set<boolean>();
	for (let turns = 0; turns < 120; turns++) {
		const sent = provider.submissions.length;
		const id = await first(test.send({ prompt: "Race" }));
		// Short and longer pauses, so the cancel lands before, during and after each step of the worker.
		for (let turn = 0; turn < turns / 4; turn++)
			await (turns % 2 ? Promise.resolve() : new Promise(setImmediate));
		const cancelled = await test.studio.jobs.act(id, "cancel").then(
			() => true,
			() => false,
		);
		await test.studio.settled();
		outcomes.add(cancelled);
		expect(provider.submissions.length - sent).toBe(cancelled ? 0 : 1);
		expect((await test.job(id)).state).toBe(cancelled ? "not-sent" : "running");
	}
	expect(outcomes).toEqual(new Set([true, false]));
});

test("a cancel that was allowed a moment ago is refused once the request has left", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const { providerKeys, jobs } = test.studio;
	const { credential } = providerKeys;
	let id = "";
	let cancel: Promise<unknown> | undefined;
	// The cancel reads the job just before the worker claims it, and acts just after.
	providerKeys.credential = (provider) => {
		const found = credential(provider);
		if (id) cancel ??= jobs.act(id, "cancel").catch((error: Error) => error.message);
		return found;
	};
	id = await first(test.send({ prompt: "Race" }));
	await test.studio.settled();
	expect(await cancel).toContain("no longer possible");
	expect(provider.submissions).toHaveLength(1);
	expect((await test.job(id)).state).toBe("running");
});

test("stopping waits for the answer to a request that is on its way", async () => {
	const provider = scriptedProvider();
	const test = await testStudio(provider);
	const leaving = Promise.withResolvers<void>();
	const answered = Promise.withResolvers<void>();
	provider.answers.push(async () => {
		leaving.resolve();
		await answered.promise;
		return { outcome: "accepted", task: "task-late" };
	});
	const id = await first(test.send({ prompt: "Closing" }));
	await leaving.promise;
	test.studio.stop();
	const closed = test.studio.close();
	answered.resolve();
	await closed;
	await using restarted = await testStudio(provider, { directory: test.directory });
	expect(await restarted.job(id)).toMatchObject({ state: "running", task: "task-late" });
});

test("a key change pauses unsent jobs, uploads again, and leaves sent ones alone", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = attachmentId();
	await test.attach(id, image);
	const { jobs } = await test.send({ prompt: "Keyed", image_urls: [id] }, { jobs: 4 });
	await test.studio.settled();
	expect(provider.submissions).toHaveLength(3);
	await test.studio.providerKeys.connect(provider.driver, "key-two");
	await test.after(1000);
	const paused = (await test.studio.jobs.activity()).items.filter((item) => item.paused);
	expect(paused).toHaveLength(1);
	const job = paused[0]?.job ?? "";
	expect(jobs).toContain(job);
	expect(await test.job(job)).toMatchObject({ state: "waiting", actions: ["resume", "cancel"] });
	expect(provider.submissions).toHaveLength(3);
	await test.studio.jobs.act(job, "resume");
	await test.studio.settled();
	expect(provider.submissions.at(-1)).toMatchObject({
		key: "key-two",
		input: { image_urls: ["https://acme.example.com/up/2"] },
	});
	expect(provider.uploads.map(({ key }) => key)).toEqual(["key-one", "key-two"]);
	// "Not found" under another key says nothing about a task.
	provider.tasks.set("task-1", { state: "missing" });
	await test.after(2000);
	provider.tasks.set("task-1", { state: "running", progress: 10 });
	await test.after(30_000);
	expect((await test.studio.jobs.activity()).items.some((item) => item.progress === 10)).toBe(true);

	await test.studio.providerKeys.remove(provider.driver);
	await expect(test.send({ prompt: "No key" })).rejects.toThrow("Add your Acme key");
});

test("a link that ends within ten minutes is uploaded again before sending", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	provider.onUpload = async () => ({ expiresAt: new Date(test.clock.now + 30 * 60_000) });
	const id = attachmentId();
	await test.attach(id, image);
	const attached = { prompt: "Edit", image_urls: [id] };
	await test.send(attached);
	await test.studio.settled();
	await test.after(19 * 60_000);
	await test.send(attached);
	await test.studio.settled();
	expect(provider.uploads).toHaveLength(1);
	// The job waits for the limit while its link runs down.
	provider.answers.push(() => ({ outcome: "refused", message: "", retryAfterMs: 2 * 60_000 }));
	await test.send(attached);
	await test.after(2 * 60_000);
	expect(provider.uploads).toHaveLength(2);
	expect(provider.submissions.at(-1)?.input.image_urls).toEqual(["https://acme.example.com/up/2"]);
});

test("a failed upload is tried again, then waits for the owner", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = attachmentId();
	await test.attach(id, image);
	provider.onUpload = async ({ fetch, signal }, name) => {
		await fetch(`https://files.example.com/public/${name}`, { method: "PUT", signal }).catch(
			() => {},
		);
		throw new ProviderError("unavailable", "The provider gave no usable answer.");
	};
	const job = await first(test.send({ prompt: "Edit", image_urls: [id] }));
	await test.studio.settled();
	expect(await test.job(job)).toMatchObject({ state: "uploading", actions: ["cancel"] });
	const noted = JSON.stringify(await test.studio.diagnostics.list({}));
	expect(noted).toContain("files.example.com/public/{file}");
	expect(noted).not.toContain(".png");
	for (let i = 0; i < 5; i++) await test.after(60_000);
	expect(await test.job(job)).toMatchObject({ paused: true, actions: ["resume", "cancel"] });
	provider.onUpload = async () => ({});
	await test.studio.jobs.act(job, "resume");
	await test.studio.settled();
	expect(await test.job(job)).toMatchObject({ state: "running" });
	expect(provider.submissions).toHaveLength(1);
});

test("a file that never arrives ends the job without sending it", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const job = await first(test.send({ prompt: "Edit", image_urls: [attachmentId()] }));
	await test.after(9 * 60_000);
	expect((await test.job(job)).state).toBe("uploading");
	await test.after(2 * 60_000);
	expect(await test.job(job)).toMatchObject({ state: "not-sent" });
	expect(provider.submissions).toEqual([]);
});

test("a task that stops answering is kept and asked about every 30 seconds", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = await first(test.send({ prompt: "Slow" }));
	await test.studio.settled();
	await test.after(2000);
	expect(provider.checks).toHaveLength(1);
	provider.tasks.set("task-1", new ProviderError("unavailable", "No answer."));
	await test.after(hour);
	const checks = provider.checks.length;
	await test.after(29_000);
	expect(provider.checks).toHaveLength(checks);
	await test.after(1000);
	expect(provider.checks).toHaveLength(checks + 1);
	expect(await test.job(id)).toMatchObject({
		state: "running",
		message: "Acme has not answered about this task. Siluet keeps asking.",
		actions: ["check", "remove"],
	});
	// One that answers but never ends can be given up too.
	provider.tasks.set("task-1", { state: "running" });
	await test.after(30_000);
	expect((await test.job(id)).actions).toEqual(["check", "remove"]);
	provider.tasks.set("task-1", finished([test.host("late", serve(image))]));
	await using restarted = await test.crash();
	await restarted.after(30_000);
	expect((await restarted.job(id)).state).toBe("done");
});

const task = async (
	test: TestStudio,
	provider: ReturnType<typeof scriptedProvider>,
	state: TaskState,
) => {
	const id = await first(test.send({ prompt: "Result" }));
	await test.studio.settled();
	provider.tasks.set((await test.job(id)).task ?? "", state);
	await test.after(2000);
	return id;
};

test("a failed or cut-off download is tried again until every file is saved, also after a restart", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	let broken = true;
	const cut = test.host("cut", serve(image));
	test.outside.cutOff.add(new URL(cut).pathname);
	const failing = test.host(
		"failing",
		() => new Response(broken ? "" : image, { status: broken ? 500 : 200 }),
	);
	const good = test.host("good", serve(image));
	const id = await task(test, provider, finished([good, cut, failing]));
	const job = await test.job(id);
	expect(job).toMatchObject({
		state: "not-saved",
		saveBy: testStart + 24 * hour,
		actions: ["save", "remove"],
	});
	expect(job.files).toHaveLength(1);
	expect((await gallery(test)).filter((name) => name.endsWith(".partial"))).toEqual([]);

	broken = false;
	test.outside.cutOff.clear();
	{
		await using restarted = await test.crash();
		await restarted.after(5 * 60_000);
		expect((await restarted.job(id)).state).toBe("done");
		expect(await gallery(restarted)).toHaveLength(3);
	}
	await test.studio.jobs.act(id, "save");
	await test.studio.settled();
	expect(await test.job(id)).toMatchObject({ state: "done", files: [{}, {}, {}] });
	expect(provider.submissions).toHaveLength(1);
});

test("a full disk keeps the job, and saving goes on when there is room", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	test.outside.freeBytes = 100;
	const id = await task(test, provider, finished([test.host("a", serve(image))]));
	expect(await test.job(id)).toMatchObject({
		state: "not-saved",
		message: new DiskFull().message,
	});
	await expect(test.attach(attachmentId(), image)).rejects.toMatchObject({ status: 409 });
	test.outside.freeBytes = 1e12;
	await test.after(30_000);
	expect((await test.job(id)).state).toBe("done");
});

test("a deleted result is given up only after its deadline", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = await task(
		test,
		provider,
		finished([test.host("gone", () => new Response("", { status: 404 }))]),
	);
	await test.after(23 * hour);
	expect(await test.job(id)).toMatchObject({ state: "not-saved", links: [{}] });
	expect((await test.job(id)).paused).toBeUndefined();
	await test.after(2 * hour);
	const job = await test.job(id);
	expect(job).toMatchObject({ state: "not-saved", paused: true, links: [] });
	expect(job.message).toContain("deleted a file");
	expect(job.saveBy).toBeUndefined();
});

test("asking for a deleted file while another is being saved tries it again", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	let isBack = false;
	const back = test.host(
		"back",
		() => new Response(isBack ? image : "", { status: isBack ? 200 : 404 }),
	);
	const asked = Promise.withResolvers<void>();
	const told = Promise.withResolvers<void>();
	let isSlow = false;
	const slow = test.host("slow", async () => {
		if (!isSlow) return new Response("", { status: 500 });
		asked.resolve();
		await told.promise;
		return new Response(image);
	});
	const id = await task(test, provider, finished([back, slow]));
	await test.after(25 * hour);
	expect(await test.job(id)).toMatchObject({ state: "not-saved", files: [] });
	[isSlow, isBack] = [true, true];
	const saving = test.after(25 * hour);
	await asked.promise;
	await test.studio.jobs.act(id, "save");
	told.resolve();
	await saving;
	await test.studio.settled();
	expect(await test.job(id)).toMatchObject({ state: "done", files: [{}, {}] });
});

test("the provider's second address is used when the first fails", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = await task(test, provider, {
		state: "finished",
		files: [
			{
				url: test.host("down", () => new Response("", { status: 502 })),
				fallbackUrl: test.host("copy", serve(image)),
			},
		],
	});
	expect(await test.job(id)).toMatchObject({ state: "done", files: [{ type: "image/png" }] });
});

test("a file is given up only when both of its addresses say that it is gone", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	let answer = () => new Response("", { status: 503 });
	const id = await task(test, provider, {
		state: "finished",
		files: [
			{
				url: test.host("down", () => answer()),
				fallbackUrl: test.host("copy", () => new Response("", { status: 404 })),
				expiresAt: new Date(testStart + hour),
			},
		],
	});
	await test.after(2 * hour);
	expect((await test.job(id)).paused).toBeUndefined();
	answer = serve(image);
	await test.after(hour);
	expect(await test.job(id)).toMatchObject({ state: "done", files: [{ type: "image/png" }] });
});

test("a crash just after a file is in place loses nothing, although its link has ended", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = await first(test.send({ prompt: "Result" }));
	await test.studio.settled();
	let served = false;
	const url = test.host("a", () => {
		if (served) return new Response("", { status: 404 });
		served = true;
		return new Response(image as BodyInit);
	});
	provider.tasks.set("task-1", finished([url]));
	const copy = await createOwnerDirectory("siluet-crash-");
	test.clock.now += 2000;
	const settled = test.studio.settled();
	const folder = join(test.directory, "gallery");
	while (!readdirSync(folder).some((name) => name.endsWith(".png")))
		await new Promise(setImmediate);
	cpSync(test.directory, copy, { recursive: true });
	await settled;
	await using restarted = await testStudio(provider, { directory: copy, at: test.clock.now });
	await restarted.after(48 * hour);
	expect(await restarted.job(id)).toMatchObject({ state: "done", files: [{ type: "image/png" }] });
	expect((await restarted.studio.gallery.list()).items).toHaveLength(1);
});

test("results with the same link are each saved, and only secure links reach a page", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const url = test.host("same", serve(image));
	const id = await task(test, provider, finished([url, url]));
	expect(await test.job(id)).toMatchObject({ state: "done", files: [{}, {}], links: [{}, {}] });
	const unsafe = await task(test, provider, finished([url, "javascript:alert(1)"]));
	expect((await test.job(unsafe)).links).toMatchObject([{ url }]);
});

test("a result without files is done and says so", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = await task(test, provider, finished([]));
	expect(await test.job(id)).toMatchObject({ state: "done", message: "Acme returned no file." });
});

test("files that a page cannot show are kept and only ever downloaded", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const svg = '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>';
	const id = await task(
		test,
		provider,
		finished(
			[svg, "<!doctype html><script>alert(1)</script>", "\0\x01 something"].map((body, n) =>
				test.host(String(n), serve(body)),
			),
		),
	);
	expect((await test.job(id)).files.map(({ type }) => type)).toEqual([
		"image/svg+xml",
		"text/html",
		"application/octet-stream",
	]);
	const { items } = await test.studio.gallery.list();
	expect(items.map(({ kind, preview }) => [kind, preview])).toEqual(
		Array(3).fill(["other", undefined]),
	);
});

test("a charge that comes late is followed for a day, apart from the job", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const pending = finished([], { charge: { state: "pending" } });
	const id = await task(test, provider, pending);
	expect(await test.job(id)).toMatchObject({ state: "done", charge: { state: "pending" } });
	expect((await test.studio.jobs.activity()).charging).toEqual([id]);
	provider.tasks.set("task-1", finished([]));
	await test.after(30_000);
	expect((await test.job(id)).charge).toEqual({ state: "settled", amount: 4, currency: "credits" });
	expect((await test.studio.jobs.activity()).charging).toEqual([]);
	const checks = provider.checks.length;
	await test.after(hour);
	expect(provider.checks).toHaveLength(checks);

	const never = await task(test, provider, { state: "failed", message: "It broke." });
	expect(await test.job(never)).toMatchObject({ state: "failed", message: "It broke." });
	await test.after(25 * hour);
	expect((await test.job(never)).charge).toEqual({ state: "unavailable" });
});

test("a charge that was settled while the task ran is kept when the last reply has none", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const settled = { state: "settled", amount: 4, currency: "credits" } as const;
	const id = await task(test, provider, { state: "running", charge: settled });
	provider.tasks.set("task-1", finished([], { charge: undefined }));
	await test.after(2000);
	expect(await test.job(id)).toMatchObject({ state: "done", charge: settled });
	const checks = provider.checks.length;
	await test.after(hour);
	expect(provider.checks).toHaveLength(checks);

	// A last reply that calls it pending is followed, and the known charge stays until there is another.
	const other = await task(test, provider, { state: "running", charge: settled });
	provider.tasks.set("task-2", finished([], { charge: { state: "pending" } }));
	await test.after(25 * hour);
	await test.after(hour);
	expect((await test.job(other)).charge).toEqual(settled);
});

test("a charge that can be compared with the estimate is not replaced by one that cannot", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const credits = { state: "settled", amount: 6, currency: "credits" } as const;
	const dollars = { state: "settled", amount: 0.03, currency: "USD" } as const;
	const running = await task(test, provider, { state: "running", charge: dollars });
	expect((await test.job(running)).charge).toEqual(dollars);
	for (const charge of [credits, dollars]) {
		provider.tasks.set("task-1", { state: "running", charge });
		await test.after(2000);
		expect((await test.job(running)).charge).toEqual(credits);
	}
	provider.tasks.set("task-1", finished([], { charge: dollars }));
	await test.after(2000);
	expect(await test.job(running)).toMatchObject({ state: "done", charge: credits });
});

test("a price that twice did not match the charge is not shown until the next catalog", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const charged = (amount: number) =>
		finished([], { charge: { state: "settled", amount, currency: "credits" } });
	const price = async () =>
		(await loadStudioPage(test.studio, "image")).models.find((m) => m.operation === "generate")
			?.price;
	/** Whether an open page would read the models again. */
	const isBehind = async (version: string) =>
		(await test.studio.jobs.activity()).catalog !== version;
	const { version } = await loadStudioPage(test.studio, "image");
	const shown = await price();
	expect(shown?.rule).toBeDefined();

	await task(test, provider, charged(4));
	await task(test, provider, {
		state: "failed",
		charge: { state: "settled", amount: 0, currency: "credits" },
	});
	const removed = await task(test, provider, charged(6));
	await test.studio.jobs.act(removed, "remove");
	expect(await price()).toEqual(shown);

	// The second one settles only after the job has ended.
	const late = await task(test, provider, finished([], { charge: { state: "pending" } }));
	expect(await price()).toEqual(shown);
	expect(await isBehind(version)).toBe(false);
	provider.tasks.set((await test.job(late)).task ?? "", charged(6));
	await test.after(30_000);
	const doubted = await price();
	expect(doubted?.rule).toBeUndefined();
	expect(doubted?.text).toContain("did not match");
	expect(doubted?.text).toEndWith("4 credits");
	expect(await isBehind(version)).toBe(true);
	expect(await isBehind((await loadStudioPage(test.studio, "image")).version)).toBe(false);
	const next = await test.studio.jobs.unreliablePrices("2026-01-03T00:00:00.000Z");
	expect(next.size).toBe(0);
});

test("an estimate from an earlier catalog says nothing about the prices of this one", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const catalogBuiltAt = "2025-12-31T00:00:00.000Z";
	const estimate = { known: true, amount: 0.02, currency: "USD", basis: "list" } as const;
	for (const task of ["task-1", "task-2"]) {
		const charge = { state: "settled", amount: 0.05, currency: "USD" } as const;
		provider.tasks.set(task, finished([], { charge }));
		const id = await first(test.send({ prompt: "A boat" }, { estimate, catalogBuiltAt }));
		await test.studio.settled();
		await test.after(2000);
		expect(await test.job(id)).toMatchObject({ state: "done", estimate, charge });
	}
	expect((await test.studio.jobs.unreliablePrices(test.studio.catalog.builtAt)).size).toBe(0);
	expect((await test.studio.jobs.unreliablePrices(catalogBuiltAt)).size).toBe(1);
});

test("a request without the date of its catalog is refused", () => {
	const request = {
		sendId: crypto.randomUUID(),
		model: { provider: "acme", operation: "generate", id: "studio/sketch:1" },
		input: {},
		attachments: [],
		jobs: 1,
		estimate: { known: false, text: "" } as const,
	};
	const catalogBuiltAt = "2026-01-01T00:00:00.000Z";
	expect(parseSend({ ...request, catalogBuiltAt })).toEqual({ ...request, catalogBuiltAt });
	for (const wrong of [undefined, 5, "", "yesterday", "2026-01-01"])
		expect(() => parseSend({ ...request, catalogBuiltAt: wrong })).toThrow("could not be read");
});

const needsMask = (id: string): TaskState => ({
	state: "needs-input",
	label: "Needs a mask",
	operation: "mask",
	input: { task_id: id },
	charge: { state: "pending" },
});

test("a mask continues the task in one other job, which alone saves it and records the charge", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const parent = await task(test, provider, needsMask("task-1"));
	expect(await test.job(parent)).toMatchObject({
		state: "needs-input",
		message: "Needs a mask",
		next: { operation: "mask", input: { task_id: "task-1" } },
	});
	const mask = attachmentId();
	await test.attach(mask, image);
	const answer = { task_id: "task-1", mask_url: mask };
	const more = { operation: "mask", continues: parent };
	await expect(test.send({ ...answer, task_id: "task-9" }, more)).rejects.toThrow(
		"does not continue",
	);
	await expect(test.send(answer, { ...more, jobs: 2 })).rejects.toThrow("only once");

	// A definite refusal gives the task back.
	provider.answers.push(() => ({ outcome: "refused", message: "The mask is empty." }));
	await test.send(answer, more);
	await test.studio.settled();
	expect(await test.job(parent)).toMatchObject({
		state: "needs-input",
		next: { operation: "mask" },
	});

	// Only one of two quick answers gets the task.
	provider.answers.push(() => ({ outcome: "accepted", task: "task-1" }));
	const [accepted, second] = await Promise.allSettled([
		test.send(answer, more),
		test.send(answer, more),
	]);
	expect([accepted?.status, second?.status].sort()).toEqual(["fulfilled", "rejected"]);
	await test.studio.settled();
	const child = (await test.studio.jobs.list()).items[0]?.job ?? "";
	expect(await test.job(parent)).toMatchObject({
		state: "continued",
		related: [expect.any(String), child],
	});
	// It still asks for the mask for a moment.
	await test.after(2000);
	expect((await test.job(child)).state).toBe("running");
	provider.tasks.set("task-1", finished([test.host("a", serve(image))]));
	await test.after(30_000);
	expect(await test.job(child)).toMatchObject({
		state: "done",
		continues: true,
		charge: { amount: 4 },
	});
	expect(await test.job(parent)).not.toContainAnyKeys(["charge", "continues"]);
	expect(await gallery(test)).toHaveLength(1);
});

test("a mask sent without the job it answers is not asked for again at once", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	provider.tasks.set("task-1", needsMask("task-1"));
	const id = await first(test.send({ task_id: "task-1" }, { operation: "mask" }));
	await test.studio.settled();
	await test.after(2000);
	expect((await test.job(id)).state).toBe("running");
	await test.after(15 * 60_000);
	expect((await test.job(id)).state).toBe("needs-input");
});

test("a mask that never arrived can be given again, by the owner only", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const parent = await task(test, provider, needsMask("task-1"));
	const mask = attachmentId();
	await test.attach(mask, image);
	const answer = { task_id: "task-1", mask_url: mask };
	provider.answers.push(() => ({ outcome: "unknown", message: "" }));
	const lost = await first(test.send(answer, { operation: "mask", continues: parent }));
	await test.studio.settled();
	await test.after(10 * 60_000);
	expect((await test.job(lost)).state).toBe("running");
	await test.after(5 * 60_000);
	expect(await test.job(lost)).toMatchObject({
		state: "needs-input",
		next: { operation: "mask", input: { task_id: "task-1" } },
	});
	expect(provider.submissions).toHaveLength(2);
	provider.answers.push(() => ({ outcome: "accepted", task: "task-1" }));
	const again = await first(test.send(answer, { operation: "mask", continues: lost }));
	await test.studio.settled();
	expect((await test.job(lost)).state).toBe("continued");
	expect((await test.job(again)).state).toBe("running");
});

test("a mask whose reply is lost follows the known task and is never sent again", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const parent = await task(test, provider, needsMask("task-1"));
	const mask = attachmentId();
	await test.attach(mask, image);
	const sent = Promise.withResolvers<void>();
	const answered = Promise.withResolvers<void>();
	provider.answers.push(async () => {
		sent.resolve();
		await answered.promise;
		return { outcome: "unknown", message: "" };
	});
	const child = await first(
		test.send({ task_id: "task-1", mask_url: mask }, { operation: "mask", continues: parent }),
	);
	await sent.promise;
	const next = scriptedProvider();
	next.tasks.set("task-1", finished([]));
	{
		await using restarted = await test.crash(next);
		await restarted.after(hour);
		expect((await restarted.job(parent)).state).toBe("continued");
		expect(await restarted.job(child)).toMatchObject({ state: "done", task: "task-1" });
		expect(next.submissions).toEqual([]);
	}
	answered.resolve();
	await test.studio.settled();
	expect(await test.job(child)).toMatchObject({ state: "running", task: "task-1" });
	provider.tasks.set("task-1", finished([test.host("a", serve(image))]));
	await test.after(hour);
	expect((await test.job(child)).state).toBe("done");
	expect(provider.submissions).toHaveLength(2);
	expect(await gallery(test)).toHaveLength(1);
});

test("a check that was already running cannot finish a task that another job took over", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const parent = await task(test, provider, needsMask("task-1"));
	const asked = Promise.withResolvers<void>();
	const told = Promise.withResolvers<void>();
	const { status } = provider.driver;
	provider.driver.status = async (...args) => {
		asked.resolve();
		await told.promise;
		return status(...args);
	};
	test.clock.now += 30_000;
	const settled = test.studio.settled();
	await asked.promise;
	provider.answers.push(() => ({ outcome: "accepted", task: "task-1" }));
	const child = await first(
		test.send({ task_id: "task-1" }, { operation: "mask", continues: parent }),
	);
	provider.tasks.set("task-1", finished([test.host("a", serve(image))]));
	told.resolve();
	await settled;
	await test.after(2000);
	expect((await test.job(parent)).state).toBe("continued");
	expect((await test.job(child)).state).toBe("done");
	expect(await gallery(test)).toHaveLength(1);
});

test("prompts stay out of the database, whether they are saved or not", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const prompts = [
		"amber lighthouse at dusk",
		"velvet orchard in the rain",
		"copper whale over a town",
	];
	provider.answers.push(
		() => ({ outcome: "refused", message: `Not allowed: "${prompts[0]}"`, code: "policy" }),
		() => ({ outcome: "refused", message: `Rejected near "VELVET orchard, in the rain"` }),
	);
	const requests = () => readdir(join(test.directory, "requests"));
	const saved = await first(test.send({ prompt: prompts[0] ?? "", size: "16:9" }));
	await test.studio.settled();
	expect(await test.job(saved)).toMatchObject({
		input: { prompt: prompts[0] },
		options: [{ label: "Size", value: "16:9" }],
		message: 'Not allowed: "[withheld]"',
	});

	// Turned off while a job still waits: it goes on from memory, and every file is deleted.
	provider.driver.limits.submit = { count: 1, perMs: 1000 };
	const waiting = await first(test.send({ prompt: prompts[1] ?? "" }));
	expect(await requests()).toHaveLength(2);
	await test.studio.preferences.set("savePrompts", false);
	expect(await requests()).toEqual([]);
	expect((await test.job(saved)).input).toBeUndefined();
	await test.after(1000);
	expect(provider.submissions.at(-1)?.input.prompt).toBe(prompts[1] as string);
	expect((await test.job(waiting)).message).toContain("may repeat your prompt");

	const unsaved = await first(test.send({ prompt: prompts[2] ?? "" }));
	expect((await test.job(unsaved)).input).toBeUndefined();
	const next = scriptedProvider();
	{
		// Only memory held it, so after a restart nothing can be sent.
		await using restarted = await test.crash(next);
		await restarted.after(hour);
		expect((await restarted.job(unsaved)).state).toBe("not-sent");
		expect(next.submissions).toEqual([]);
	}
	await test.after(1000);
	expect(await requests()).toEqual([]);
	const stored = await databaseBytes(test);
	expect(stored.includes("16:9")).toBe(true);
	for (const word of prompts.flatMap((prompt) => prompt.split(" ")).filter((w) => w.length > 5))
		expect([word, stored.includes(word)]).toEqual([word, false]);
	expect(stored.includes("acme.example.com/up")).toBe(false);
});

test("an error code that repeats the prompt is not stored", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	await test.studio.preferences.set("savePrompts", false);
	provider.answers.push(
		() => ({ outcome: "refused", message: "Not allowed: red fox", code: "red_fox" }),
		() => ({ outcome: "refused", message: "Not allowed: blue owl", code: "policy" }),
	);
	const ids: string[] = [];
	for (const prompt of ["Red fox", "Blue owl"]) {
		ids.push(await first(test.send({ prompt })));
		await test.studio.settled();
	}
	const messages = await Promise.all(ids.map(async (id) => (await test.job(id)).message));
	expect(messages[0]).not.toMatch(/fox/i);
	expect(messages[1]).toContain("(policy)");
	expect(JSON.stringify(await test.studio.diagnostics.list({}))).not.toMatch(/fox|owl/i);
});

test("a reply is held to the setting that applies when it arrives", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const leaving = Promise.withResolvers<void>();
	const answered = Promise.withResolvers<void>();
	provider.answers.push(async () => {
		leaving.resolve();
		await answered.promise;
		return { outcome: "refused", message: "Blocked name: Siobhan." };
	});
	const id = await first(test.send({ prompt: "Portrait of Siobhan in a garden" }));
	await leaving.promise;
	await test.studio.preferences.set("savePrompts", false);
	answered.resolve();
	await test.studio.settled();
	expect((await test.job(id)).message).toContain("may repeat your prompt");
	expect((await databaseBytes(test)).includes("Siobhan")).toBe(false);
});

test("a reply that arrives while saving prompts is being turned off is held to the new setting", async () => {
	const provider = scriptedProvider();
	provider.driver.limits.submit = { count: 1, perMs: 1000 };
	await using test = await testStudio(provider);
	const leaving = Promise.withResolvers<void>();
	const answered = Promise.withResolvers<void>();
	provider.answers.push(async () => {
		leaving.resolve();
		await answered.promise;
		return { outcome: "refused", message: "Blocked name: Siobhan." };
	});
	const id = await first(test.send({ prompt: "Portrait of Siobhan in a garden" }));
	await leaving.promise;
	const waiting = await first(test.send({ prompt: "Next" }));
	// The setting reads this prompt before it changes, and a pipe makes it wait for that.
	const path = join(test.directory, "requests", `${waiting}.json`);
	await rm(path);
	expect(Bun.spawnSync(["mkfifo", path]).success).toBe(true);
	const changed = test.studio.preferences.set("savePrompts", false);
	await Bun.sleep(20);
	answered.resolve();
	await Bun.sleep(50);
	await writeFile(path, JSON.stringify({ prompt: "Next" }));
	await changed;
	await test.studio.settled();
	expect((await test.job(id)).message).toContain("may repeat your prompt");
	expect((await databaseBytes(test)).includes("Siobhan")).toBe(false);
});

test("a reply that cannot be recorded yet holds up nothing else, and is recorded later", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const failed = Promise.withResolvers<void>();
	let isBroken = true;
	const reply = { outcome: "refused" as const, message: "" };
	Object.defineProperty(reply, "message", {
		get() {
			if (!isBroken) return "Not allowed.";
			failed.resolve();
			throw new Error("The disk does not answer.");
		},
	});
	provider.answers.push(() => reply);
	const id = await first(test.send({ prompt: "Kept safe" }));
	await failed.promise;
	await test.studio.preferences.set("savePrompts", false);
	expect((await test.job(id)).state).toBe("submitting");
	isBroken = false;
	await test.studio.settled();
	expect(await test.job(id)).toMatchObject({ state: "failed", message: "Not allowed." });
	expect(provider.submissions).toHaveLength(1);
});

test("words from the prompt of an earlier job are held back from the jobs that build on it", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const name = "t".repeat(400);
	provider.answers.push(() => ({ outcome: "accepted", task: name }));
	const parent = await first(test.send({ prompt: "Portrait of Siobhan in heavy rain" }));
	await test.studio.settled();
	provider.tasks.set(name, needsMask(name));
	await test.after(2000);
	const refuse = () => ({ outcome: "refused" as const, message: "Blocked: Siobhan in heavy rain" });
	provider.answers.push(refuse, refuse);
	const mask = attachmentId();
	await test.attach(mask, image);
	const jobs = [
		// One names the task by hand, the other continues it.
		await first(test.send({ task_id: name })),
		await first(
			test.send({ task_id: name, mask_url: mask }, { operation: "mask", continues: parent }),
		),
	];
	await test.studio.settled();
	for (const id of jobs) expect((await test.job(id)).message).toContain("may repeat your prompt");
	expect((await databaseBytes(test)).includes("Siobhan")).toBe(false);
});

test("diagnostics never quote a name from a prompt, and a job may while prompts are saved", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	provider.answers.push(() => ({ outcome: "refused", message: "Blocked name: Siobhan." }));
	const id = await first(test.send({ prompt: "Portrait of Siobhan" }));
	await test.studio.settled();
	expect((await test.job(id)).message).toBe("Blocked name: Siobhan.");
	expect(JSON.stringify(await test.studio.diagnostics.list({}))).not.toContain("Siobhan");
});

test("what Siluet says about the files stays when the prompt is gone", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	await test.studio.preferences.set("savePrompts", false);
	const id = await first(test.send({ prompt: "Four images" }));
	await test.studio.settled();
	await using restarted = await test.crash();
	const notice = "Images that failed: 1.";
	let isDown = true;
	const file = test.host(
		"a",
		() => new Response(isDown ? "" : image, { status: isDown ? 500 : 200 }),
	);
	provider.tasks.set("task-1", finished([file], { notice }));
	await restarted.after(2000);
	expect(await restarted.job(id)).toMatchObject({
		state: "not-saved",
		message: `A file could not be downloaded. ${notice}`,
	});
	isDown = false;
	await restarted.after(5 * 60_000);
	expect(await restarted.job(id)).toMatchObject({ state: "done", message: notice });
});

test("a prompt file that could not be deleted is deleted at the next start", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = await first(test.send({ prompt: "Leftover" }));
	await test.studio.settled();
	const path = join(test.directory, "requests", `${id}.json`);
	const text = await readFile(path);
	await test.studio.preferences.set("savePrompts", false);
	await test.studio.preferences.set("savePrompts", true);
	await writeFile(path, text);
	expect((await test.job(id)).input).toBeUndefined();
	await using restarted = await test.crash();
	expect(await readdir(join(restarted.directory, "requests"))).toEqual([]);
});

test("a message is withheld when the prompt is gone and cannot be compared", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	await test.studio.preferences.set("savePrompts", false);
	const id = await first(test.send({ prompt: "Gone after a restart" }));
	await test.studio.settled();
	await using restarted = await test.crash();
	provider.tasks.set("task-1", { state: "failed", message: "Something about it" });
	await restarted.after(2000);
	const { message } = await restarted.job(id);
	expect(message).toContain("may repeat your prompt");
	expect(message).not.toContain("Something");
});

test("start keeps finished files, drops partial ones and notices missing ones", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	await task(
		test,
		provider,
		finished([test.host("a", serve(image)), test.host("b", serve(image))]),
	);
	const [kept = "", lost = ""] = await gallery(test);
	const folder = join(test.directory, "gallery");
	await writeFile(join(folder, "mine.png"), image);
	await writeFile(join(folder, ".half.partial"), "x");
	await rm(join(folder, lost));
	await using restarted = await test.crash();
	expect(await gallery(restarted)).toEqual([kept, "mine.png"].sort());
	const { items } = await restarted.studio.gallery.list();
	expect(items.map(({ name }) => name)).toEqual([kept]);

	const [item] = items;
	await restarted.studio.gallery.remove(item?.id ?? "");
	expect(await gallery(restarted)).toEqual(["mine.png"]);
	expect(await restarted.studio.gallery.open(item?.id ?? "")).toBeNull();
});

test("a removed job leaves its files in Gallery and nothing else", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = await task(test, provider, finished([test.host("a", serve(image))]));
	await test.studio.jobs.act(id, "remove");
	expect(await test.studio.jobs.detail(id)).toBeNull();
	const { items } = await test.studio.gallery.list();
	expect(items).toHaveLength(1);
	expect(items[0]?.job).toBeUndefined();
	expect(await readdir(join(test.directory, "requests"))).toEqual([]);
});

test("the server refuses reserved fields and unknown models, but not an unexpected option", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const refused = (input: Parameters<TestStudio["send"]>[0], more = {}) =>
		expect(test.send(input, more)).rejects;
	await refused({ prompt: "x", callback_url: "https://a.example" }).toThrow(
		"Siluet sets callback_url",
	);
	await refused({ metadata: { deep: [{ model: "other" }] } }).toThrow("Siluet sets model");
	await refused({ extra: { model: "other" } }).toThrow("Siluet sets model");
	await refused({ client_id: "mine" }, { operation: "referenced" }).toThrow(
		"Siluet sets client_id",
	);
	await refused({ prompt: "x" }, { operation: "unknown" }).toThrow("no longer available");
	await refused({ image_urls: [attachmentId()] }, { attachments: [] }).toThrow("not added");
	await test.send({ prompt: "x", quality: "extreme", other: true });
	await test.studio.settled();
	expect(provider.submissions).toMatchObject([{ input: { quality: "extreme", other: true } }]);
});
