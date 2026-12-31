import { expect, test } from "bun:test";
import { finished, first, image, needsMask, serve, task } from "../../../tests/fixtures/jobs";
import { attachmentId, scriptedProvider, testStudio } from "../../../tests/fixtures/studio";
import { loadHomePage } from "./pages";

const minute = 60_000;

test("Home shows the newest pictures and leaves out other files", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider, { savePrompts: true });
	expect(await loadHomePage(test.studio)).toMatchObject({
		connected: true,
		unfinished: { items: [], more: 0 },
		recent: [],
	});
	const jobs: string[] = [];
	for (let at = 0; at < 6; at++)
		jobs.unshift(await task(test, provider, finished([test.host("picture", serve(image))])));
	await task(test, provider, finished([test.host("notes", serve("Only text"))]));

	const { recent, unfinished } = await loadHomePage(test.studio);
	const { files } = await test.studio.jobs.activity();
	expect(recent.map(({ job }) => job)).toEqual(jobs.slice(0, 5));
	expect(recent[0]).toMatchObject({
		promptLine: "Result",
		title: "Sketch 1 (Generate)",
		type: "image/png",
	});
	expect(unfinished.items).toEqual([]);

	// The picture stays when its job goes, but the prompt does not.
	await test.studio.jobs.act(jobs[0] ?? "", "remove");
	// An open page hears of it, although the job is in neither answer of Activity.
	expect((await test.studio.jobs.activity()).files).not.toBe(files);
	const [kept] = (await loadHomePage(test.studio)).recent;
	expect(kept?.id).toBe(recent[0]?.id ?? "");
	expect(kept).not.toHaveProperty("job");
	expect(kept).not.toHaveProperty("promptLine");
	await test.studio.preferences.set("savePrompts", false);
	expect(JSON.stringify(await loadHomePage(test.studio))).not.toContain("Result");
});

test("Home shows a few unfinished jobs, those that need the owner first, and none that ended", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider, { savePrompts: true });
	const running = await task(test, provider, { state: "running", progress: 40 });
	await task(test, provider, { state: "failed", message: "Blocked." });
	provider.answers.push(() => ({ outcome: "unknown", message: "No reply." }));
	const uncertain = await first(test.send({ prompt: "Lost" }));
	await test.studio.settled();
	const waiting = await task(test, provider, needsMask("task-4"));
	await test.after(minute);
	await task(test, provider, { state: "running" });

	const { items, more } = (await loadHomePage(test.studio)).unfinished;
	expect(items.map(({ job }) => job)).toEqual([waiting, uncertain, running]);
	expect(more).toBe(1);
	expect(items[0]).toMatchObject({ promptLine: "Result", message: "Needs a mask" });
	expect(items[2]).toMatchObject({ state: "running", progress: 40 });
	// It agrees with Activity, so an open page reads it again only when something changed.
	const activity = await test.studio.jobs.activity();
	for (const { job, details } of items)
		expect(activity.items.find((item) => item.job === job)?.details).toBe(details);
	expect(activity.items).toHaveLength(5);
	expect(JSON.stringify(activity)).not.toContain("Result");
});

test("a job whose saving stopped comes before those that Siluet tries again", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const failing = { url: test.host("failing", () => new Response("", { status: 500 })) };
	const deleted = {
		url: test.host("deleted", () => new Response("", { status: 404 })),
		expiresAt: new Date(test.clock.now + 30 * minute),
	};
	const retried = await task(test, provider, { state: "finished", files: [failing] });
	const stopped = await task(test, provider, { state: "finished", files: [deleted] });
	await test.after(60 * minute);

	const { items } = (await loadHomePage(test.studio)).unfinished;
	expect(items.map(({ job, paused }) => [job, paused])).toEqual([
		[stopped, true],
		[retried, undefined],
	]);
});

test("Home counts every job that a lock would lose, also those it does not show", async () => {
	for (const [savePrompts, lost] of [
		[false, 4],
		[true, 0],
	] as const) {
		const provider = scriptedProvider();
		provider.driver.limits.submit = { count: 1, perMs: 60_000 };
		await using test = await testStudio(provider, { savePrompts });
		await test.send({ prompt: "Waiting" }, { jobs: 5 });
		await test.studio.settled();
		expect((await loadHomePage(test.studio)).lostByLocking).toBe(lost);
		// Its file is still in the tab.
		await test.send({ prompt: "Uploading", image_urls: [attachmentId()] });
		expect((await loadHomePage(test.studio)).lostByLocking).toBe(lost + 1);
	}
});
