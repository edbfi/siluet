import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import {
	attachmentId,
	scriptedProvider,
	type TestStudio,
	testStudio,
} from "../../../../tests/fixtures/studio";
import { parseSend } from "./send";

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

test("Send checks the catalog date and accepts only measured lengths of attached clips", () => {
	const clip = attachmentId();
	const request = {
		sendId: crypto.randomUUID(),
		model: { provider: "acme", operation: "generate", id: "studio/sketch:1" },
		input: { video_url: clip },
		attachments: [clip],
		jobs: 1,
		estimate: { known: false, text: "" } as const,
	};
	const catalogBuiltAt = "2026-01-01T00:00:00.000Z";
	expect(parseSend({ ...request, catalogBuiltAt })).toEqual({ ...request, catalogBuiltAt });
	for (const wrong of [undefined, 5, "", "yesterday", "2026-01-01"])
		expect(() => parseSend({ ...request, catalogBuiltAt: wrong })).toThrow("could not be read");
	for (const clipSeconds of [
		null,
		[],
		{ [attachmentId()]: 3 },
		{ [clip]: "4" },
		{ [clip]: 0 },
		{ [clip]: -1 },
		{ [clip]: Infinity },
	])
		expect(() => parseSend({ ...request, catalogBuiltAt, clipSeconds })).toThrow(
			"could not be read",
		);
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
