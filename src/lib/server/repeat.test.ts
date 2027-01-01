import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { finished, first, image, needsMask, task } from "../../../tests/fixtures/jobs";
import {
	attachmentId,
	scriptedProvider,
	sketchRequest,
	testStudio,
} from "../../../tests/fixtures/studio";
import type { JobDetail, RepeatRequest } from "../core/contract";
import { parseSend } from "./jobs/send";
import { loadDraft, loadJobPage } from "./pages";

const estimate = { known: true, currency: "credits", amount: 4, basis: "exact" } as const;
const press = (repeat: string): RepeatRequest => ({
	sendId: crypto.randomUUID(),
	repeat,
	estimate,
});

test("one repeat after restart keeps the selected request, seed and prepared image and mask", async () => {
	const provider = scriptedProvider();
	await using original = await testStudio(provider, { savePrompts: true });
	await original.studio.preferences.set("saveInputs", true);
	const photo = attachmentId();
	const mask = attachmentId();
	await original.attach(photo, image);
	await original.attach(mask, await sharp(image).greyscale().png().toBuffer());
	const input = { prompt: "Change the sky", seed: 0, image_urls: [photo], mask_url: mask };
	provider.tasks.set("task-1", finished([]));
	provider.tasks.set("task-2", finished([]));
	const id = await first(original.send(input, { jobs: 2 }));
	await original.studio.settled();
	await original.after(2000);
	await original.studio.attachments.release(photo);
	await original.studio.attachments.release(mask);
	await original.after(120_000);
	expect(provider.submissions).toHaveLength(2);
	expect(provider.uploads).toHaveLength(2);

	await using reopened = await original.crash();
	const { studio } = reopened;
	expect((await loadJobPage(studio, id))?.offer).toEqual({ output: "image", estimate });
	const draft = await loadDraft(studio, id, "tab");
	expect(draft?.input).toEqual(input);
	expect(draft?.fileLabels).toEqual({ [photo]: "Images 1", [mask]: "Mask" });
	expect(draft?.retained?.map(({ id }) => id).sort()).toEqual([photo, mask].sort());
	expect(provider.submissions).toHaveLength(2);

	const request = press(id);
	const send = () =>
		studio.jobs.send(parseSend({ ...request, jobs: 5, input: { prompt: "Other" } }));
	const [reply, other] = await Promise.all([send(), send()]);
	expect(reply).toEqual(other);
	expect(reply.jobs).toHaveLength(1);
	const repeated = reply.jobs[0] ?? "";
	await studio.settled();
	expect(await reopened.job(repeated)).toMatchObject({ input, batch: { jobs: 1 }, estimate });
	expect(provider.submissions).toHaveLength(3);
	expect(provider.submissions[2]?.input).toEqual(provider.submissions[0]?.input);
	expect(provider.uploads).toHaveLength(2);

	const edited = { ...input, prompt: "Change the clouds" };
	const edit = await first(reopened.send(edited, { held: [photo, mask] }));
	await studio.settled();
	expect((await reopened.job(edit)).input).toEqual(edited);
	expect((await reopened.job(id)).input).toEqual(input);
	expect(provider.submissions[3]?.input).toEqual({
		...provider.submissions[0]?.input,
		prompt: edited.prompt,
	});
	expect(provider.uploads).toHaveLength(2);

	// Reconnecting with this ID still gets the answer, even after the original is gone.
	await studio.jobs.act(id, "remove");
	expect(await send()).toEqual(reply);
	await expect(studio.jobs.send(press(id))).rejects.toMatchObject({ status: 404 });
	expect(provider.submissions).toHaveLength(4);
});

test("a retained clip keeps its measured length for editing and pricing repeats after restart", async () => {
	const provider = scriptedProvider();
	await using original = await testStudio(provider, { savePrompts: true });
	await original.studio.preferences.set("saveInputs", true);
	const clip = attachmentId();
	const input = { video_url: clip };
	const request = sketchRequest(original.studio, input, { clipSeconds: { [clip]: 3.25 } });
	provider.tasks.set("task-1", finished([]));
	provider.tasks.set("task-2", finished([]));
	const job = await first(original.studio.jobs.send(parseSend(request)));
	await original.attach(clip, "\0\0\0\x18ftypisom test");
	await original.studio.settled();
	await original.after(2000);

	await using reopened = await original.crash();
	const { studio } = reopened;
	const model = studio.catalog.models.find((spec) => spec.operation === "generate");
	if (!model?.price) throw new Error("Missing test model");
	model.input = { type: "object", properties: { video_url: { type: "string", format: "uri" } } };
	model.price.rule = { kind: "quantity", name: "seconds", paths: [["video_url"]], round: "up" };
	expect(await first(studio.jobs.send({ ...request, clipSeconds: { [clip]: 9 } }))).toBe(job);
	expect((await loadDraft(studio, job, "tab"))?.retained).toMatchObject([
		{ id: clip, seconds: 3.25 },
	]);
	expect((await loadJobPage(studio, job))?.offer).toEqual({ output: "image", estimate });
	const repeat = parseSend({ ...press(job), clipSeconds: { [clip]: 9 } });
	const repeated = await first(studio.jobs.send(repeat));
	await studio.settled();
	await reopened.after(2000);
	expect((await loadJobPage(studio, repeated))?.offer).toEqual({ output: "image", estimate });
	expect(provider.submissions.map(({ input }) => input)).toEqual([
		{ video_url: "https://acme.example.com/up/1" },
		{ video_url: "https://acme.example.com/up/1" },
	]);
});

test("a missing or unretained file blocks a repeat, even if another job kept the same input", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider, { savePrompts: true });
	const { studio, directory } = test;
	const photo = attachmentId();
	await test.attach(photo, image);
	provider.tasks.set("task-1", finished([]));
	provider.tasks.set("task-2", finished([]));
	const input = { prompt: "First", image_urls: [photo] };
	const firstJob = await first(test.send(input));
	await studio.preferences.set("saveInputs", true);
	const second = await first(test.send({ ...input, prompt: "Second" }));
	await studio.settled();
	await test.after(2000);
	await expect(studio.jobs.send(press(firstJob))).rejects.toThrow("missing");
	expect((await loadDraft(studio, firstJob, "tab"))?.retained).toBeUndefined();
	expect((await loadJobPage(studio, second))?.offer).toEqual({ output: "image", estimate });
	await rm(join(directory, "attachments", photo.slice("attachment:".length)));
	await expect(studio.jobs.send(press(second))).rejects.toThrow("missing");
	expect(await loadDraft(studio, second, "tab")).toMatchObject({
		fileLabels: { [photo]: "Images 1" },
	});
	expect(provider.submissions).toHaveLength(2);
});

test("turning on metadata removal blocks reuse of an unchanged image, even in an open draft", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider, { savePrompts: true });
	const { studio } = test;
	await studio.preferences.set("saveInputs", true);
	await studio.preferences.set("cleanImages", false);
	const photo = attachmentId();
	await test.attach(photo, image);
	provider.tasks.set("task-1", finished([]));
	const input = { prompt: "Earlier", image_urls: [photo] };
	const job = await first(test.send(input));
	await studio.settled();
	await test.after(2000);
	expect((await loadDraft(studio, job, "tab"))?.retained?.[0]?.treatment).toBe("as-is");
	const before = await studio.jobs.activity();
	await studio.preferences.set("cleanImages", true);
	expect((await studio.jobs.activity()).inputs).not.toBe(before.inputs);
	await expect(studio.jobs.send(press(job))).rejects.toMatchObject({ status: 409 });
	await expect(test.send(input, { held: [photo] })).rejects.toThrow("metadata removal");
	expect((await loadDraft(studio, job, "tab"))?.retained).toBeUndefined();
	expect(provider.submissions).toHaveLength(1);
});

test("the price and model are checked on the server again when the button is pressed", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider, { savePrompts: true });
	const { jobs, catalog } = test.studio;
	const id = await task(test, provider, finished([]));
	const request = press(id);
	const model = catalog.models.find((spec) => spec.operation === "generate");
	if (!model?.price) throw new Error("Missing test model");
	expect(await jobs.offer(await test.job(id))).toEqual({ output: "image", estimate });
	await expect(jobs.send({ ...request, estimate: { ...estimate, amount: 1 } })).rejects.toThrow(
		"price",
	);
	const price = model.price;
	model.price = { ...price, rule: { kind: "number", value: 5 } };
	await expect(jobs.send(request)).rejects.toThrow("price");
	model.price = { ...price, rule: undefined };
	await expect(jobs.send(request)).rejects.toThrow("price");
	model.price = price;
	model.input = { ...model.input, required: ["mask_url"] };
	await expect(jobs.send(request)).rejects.toThrow("settings");
	catalog.models.splice(catalog.models.indexOf(model), 1);
	await expect(jobs.send(request)).rejects.toThrow("another model");
	expect(provider.submissions).toHaveLength(1);
});

test("the server never repeats a lost submission or either side of a continuation", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider, { savePrompts: true });
	const { studio } = test;
	const parent = await task(test, provider, needsMask("task-1"));
	provider.answers.push(() => ({ outcome: "accepted", task: "task-1" }));
	const child = await first(
		test.send({ task_id: "task-1" }, { operation: "mask", continues: parent }),
	);
	await studio.settled();
	provider.tasks.set("task-1", finished([]));
	await test.after(30_000);
	expect((await test.job(child)).state).toBe("done");
	provider.answers.push(() => ({ outcome: "unknown", message: "No reply." }));
	const lost = await first(test.send({ prompt: "Only once" }));
	await studio.settled();
	expect((await test.job(lost)).state).toBe("uncertain");
	for (const source of [parent, child, lost])
		await expect(studio.jobs.send(press(source))).rejects.toMatchObject({ status: 409 });
	await test.after(30_000);
	expect(provider.submissions).toHaveLength(3);
});

test("a repeat cannot use a price that has since become unreliable", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider, { savePrompts: true });
	const different = finished([], { charge: { state: "settled", amount: 8, currency: "credits" } });
	const id = await task(test, provider, different);
	const { jobs } = test.studio;
	expect(await jobs.offer(await test.job(id))).toEqual({ output: "image", estimate });
	await task(test, provider, different);
	await expect(jobs.send(press(id))).rejects.toThrow("Review the price");
	expect(provider.submissions).toHaveLength(2);
});

test("links, incompatible values and missing requests require review", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider, { savePrompts: true });
	const { studio } = test;
	const id = await task(test, provider, finished([]));
	const job = await test.job(id);
	const changes: Partial<JobDetail>[] = [
		{ state: "needs-input" },
		{ state: "submitting" },
		{ input: { task_id: "task-1" } },
		{ input: { image_urls: ["https://example.com/temporary"] } },
		{ input: { seed: "wrong" } },
		{ input: { removed: true } },
		{ estimate: { known: false, text: "" } },
	];
	for (const change of changes)
		expect(await studio.jobs.offer({ ...job, ...change })).toHaveProperty("reason");
	await studio.preferences.set("savePrompts", false);
	await expect(studio.jobs.send(press(id))).rejects.toThrow("no saved prompt");
	expect(provider.submissions).toHaveLength(1);
});
