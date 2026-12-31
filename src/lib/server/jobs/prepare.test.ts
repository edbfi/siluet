import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { first, hour, image } from "../../../../tests/fixtures/jobs";
import { databaseText } from "../../../../tests/fixtures/storage";
import { attachmentId, scriptedProvider, testStudio } from "../../../../tests/fixtures/studio";
import { ProviderError } from "../../core/driver";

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
	// Anyone can open such a link, so it is stored sealed.
	const stored = await databaseText(test.storage);
	expect(stored.includes(id)).toBe(true);
	expect(stored.includes("acme.example.com/up")).toBe(false);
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
