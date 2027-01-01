import { expect, test } from "bun:test";
import { finished, first, image, serve, task } from "../../../../tests/fixtures/jobs";
import { scriptedProvider, type TestStudio, testStudio } from "../../../../tests/fixtures/studio";

const minute = 60_000;

test("the newest result in Activity identifies only its job and save order", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider, { savePrompts: true });
	const job = await task(test, provider, finished([test.host("photo", serve(image))]));
	const { latest } = await test.studio.jobs.activity();
	if (!latest) throw new Error("Missing result.");
	expect(latest).toEqual({ seq: expect.any(Number), job });
	await test.studio.jobs.act(job, "remove");
	expect((await test.studio.jobs.activity()).latest).toEqual({ seq: latest.seq, job: null });
});

/** What Activity says of the only job, which a page must agree with. */
async function readItem(test: TestStudio) {
	const [item] = (await test.studio.jobs.activity()).items;
	if (!item) throw new Error("The job is not in Activity.");
	expect((await test.job(item.job)).details).toBe(item.details);
	expect((await test.studio.jobs.list()).items[0]?.details).toBe(item.details);
	return item;
}

test("a new reason or a saved file changes a job's details in Activity, which does not tell them", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	let isBack = false;
	const back = test.host(
		"back",
		() => new Response(isBack ? image : "", { status: isBack ? 200 : 500 }),
	);
	const failing = test.host("failing", () => new Response("", { status: 500 }));
	const id = await task(test, provider, finished([failing, back]));
	const failed = await readItem(test);
	expect(failed.state).toBe("not-saved");

	// Another attempt with the same end shows nothing new.
	await test.after(5 * minute);
	expect(await readItem(test)).toEqual(failed);

	test.outside.freeBytes = 100;
	isBack = true;
	await test.after(5 * minute);
	const full = await readItem(test);
	expect(full).toEqual({ ...failed, details: full.details });
	expect(full.details).not.toBe(failed.details);

	test.outside.freeBytes = 1e12;
	await test.after(5 * minute);
	const partly = await readItem(test);
	const { files, message = "" } = await test.job(id);
	expect(files).toHaveLength(1);
	expect(partly).toEqual({ ...failed, details: partly.details });
	expect([failed.details, full.details]).not.toContain(partly.details);
	expect(message).toBe("A file could not be downloaded.");
	const told = JSON.stringify(await test.studio.jobs.activity());
	for (const text of [message, files[0]?.name ?? "", files[0]?.id ?? ""])
		expect(told).not.toContain(text);

	// Another process has another key, so nothing can be learned by comparing the two.
	await using restarted = await test.crash();
	expect((await readItem(restarted)).details).not.toBe(partly.details);
});

test("a running job's details follow the provider's words and what the owner can do, not its progress", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	await first(test.send({ prompt: "Result" }));
	await test.studio.settled();
	const say = async (message: string, progress: number) => {
		provider.tasks.set("task-1", { state: "running", message, progress });
		await test.after(minute);
		return readItem(test);
	};
	const queued = await say("In a queue.", 10);
	expect(await say("In a queue.", 20)).toEqual({ ...queued, progress: 20 });
	const started = await say("Started.", 20);
	expect(started.details).not.toBe(queued.details);
	// After an hour the owner can give the task up.
	await test.after(60 * minute);
	expect((await readItem(test)).details).not.toBe(started.details);
});

test("a job's details follow a message that only pages may show", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider, { savePrompts: true });
	await first(test.send({ prompt: "Portrait of Siobhan" }));
	await test.studio.settled();
	const say = async (message: string) => {
		provider.tasks.set("task-1", { state: "running", message });
		await test.after(minute);
		return (await readItem(test)).details;
	};
	const drawing = await say("Drawing Siobhan");
	expect(await say("Drawing Siobhan")).toBe(drawing);
	expect(await say("Painting Siobhan")).not.toBe(drawing);
	expect(JSON.stringify(await test.studio.jobs.activity())).not.toMatch(/Painting|Siobhan/);
});

test("a job's details follow its links and its kept prompt, which only its own page shows", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider, { savePrompts: true });
	const gone = test.host("gone", () => new Response("", { status: 404 }));
	const failing = test.host("failing", () => new Response("", { status: 500 }));
	const files = [{ url: gone }, { url: failing }];
	const id = await task(test, provider, { state: "finished", files });
	const both = await readItem(test);
	expect((await test.job(id)).links).toHaveLength(2);

	// The provider did not say how long it keeps them, so a missing file is given up after a day.
	await test.after(25 * 60 * minute);
	const one = await readItem(test);
	expect((await test.job(id)).links).toHaveLength(1);
	expect(one).toEqual({ ...both, details: one.details });
	expect(one.details).not.toBe(both.details);

	expect((await test.job(id)).input).toBeDefined();
	await test.studio.preferences.set("savePrompts", false);
	expect((await test.job(id)).input).toBeUndefined();
	expect((await readItem(test)).details).not.toBe(one.details);
});
