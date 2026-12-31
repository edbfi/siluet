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

test("Home tells jobs that Siluet can finish by itself from those that a lock ends", async () => {
	const provider = scriptedProvider();
	provider.driver.limits.submit = { count: 1, perMs: 60_000 };
	await using test = await testStudio(provider);
	const leaving = async () => (await loadHomePage(test.studio)).leaving;
	await test.send({ prompt: "One at once" }, { jobs: 5 });
	await test.studio.settled();
	expect(await leaving()).toEqual({
		running: 1,
		waiting: 4,
		sending: 0,
		lost: 4,
		stuck: 0,
		later: 0,
	});
	// Its file is still in the tab.
	await test.send({ prompt: "Uploading", image_urls: [attachmentId()] });
	expect(await leaving()).toEqual({
		running: 1,
		waiting: 4,
		sending: 0,
		lost: 5,
		stuck: 1,
		later: 0,
	});
	// Those that were sent with the earlier key wait for the owner.
	await test.studio.providerKeys.connect(provider.driver, "key-two");
	await test.after(minute);
	expect(await leaving()).toMatchObject({ waiting: 0, stuck: 5, later: 0 });

	await using saving = await testStudio(provider, { savePrompts: true });
	await saving.send({ prompt: "Kept" }, { jobs: 5 });
	await saving.studio.settled();
	expect((await loadHomePage(saving.studio)).leaving.lost).toBe(0);
});

test("a job that needs the owner, or whose charge is open, is not one to finish", async () => {
	const provider = scriptedProvider({ find: true });
	await using test = await testStudio(provider);
	await task(test, provider, needsMask("task-1"));
	await task(test, provider, {
		state: "failed",
		message: "Blocked.",
		charge: { state: "pending" },
	});
	provider.answers.push(() => ({ outcome: "unknown", message: "No reply." }));
	await test.send({ prompt: "Lost" });
	await test.studio.settled();
	const none = { running: 0, waiting: 0, sending: 0, lost: 0, stuck: 0, later: 0 };
	expect((await loadHomePage(test.studio)).leaving).toEqual(none);
	// Siluet goes on trying to save this one.
	const failing = { url: test.host("failing", () => new Response("", { status: 500 })) };
	await task(test, provider, { state: "finished", files: [failing] });
	expect((await loadHomePage(test.studio)).leaving).toEqual({ ...none, running: 1 });
	// It looks for the task of this one, but not for ever.
	provider.answers.push(() => ({ outcome: "unknown", message: "No reply." }));
	await test.send({ prompt: "Referenced" }, { operation: "referenced" });
	await test.studio.settled();
	expect((await loadHomePage(test.studio)).leaving.running).toBe(2);
	await test.after(60 * minute);
	expect((await loadHomePage(test.studio)).leaving.running).toBe(1);
});

test("a job that is being sent is not called lost, since it may still be accepted", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const answered = Promise.withResolvers<void>();
	provider.answers.push(async () => {
		await answered.promise;
		return { outcome: "accepted", task: "task-late" };
	});
	await test.send({ prompt: "On its way" });
	while (!provider.submissions.length) await Bun.sleep(1);
	const { leaving } = await loadHomePage(test.studio);
	answered.resolve();
	expect(leaving).toEqual({ running: 1, waiting: 0, sending: 1, lost: 0, stuck: 0, later: 0 });
});

test("Home names jobs that nothing but the owner's key can move apart from those it finishes", async () => {
	const provider = scriptedProvider();
	provider.driver.limits.submit = { count: 1, perMs: 60_000 };
	await using test = await testStudio(provider);
	await test.send({ prompt: "Two" }, { jobs: 2 });
	await test.studio.settled();
	await test.studio.providerKeys.remove(provider.driver);
	const leaving = async () => (await loadHomePage(test.studio)).leaving;
	const none = { running: 0, waiting: 0, sending: 0 };
	expect(await leaving()).toEqual({ ...none, lost: 1, stuck: 1, later: 1 });
	// Another key helps the job that runs already. The other one still asks the owner first.
	await test.studio.providerKeys.connect(provider.driver, "key-two");
	expect(await leaving()).toEqual({ ...none, running: 1, lost: 1, stuck: 1, later: 0 });
});
