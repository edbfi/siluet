import { expect, test } from "bun:test";
import {
	finished,
	first,
	gallery,
	hour,
	image,
	serve,
	task,
} from "../../../../tests/fixtures/jobs";
import { scriptedProvider, testStudio } from "../../../../tests/fixtures/studio";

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
	expect(job.files.map(({ name }) => name)).toEqual(names);
	expect(await gallery(test)).toEqual(job.files.map(({ id }) => id).sort());

	const { items } = await test.studio.gallery.list();
	expect(items).toMatchObject([
		{ job: id, kind: "image", type: "image/png", size: image.length },
		{ job: id, kind: "image", title: "Sketch 1 (Generate)" },
	]);
	expect(items[0]?.preview).toBeString();
	expect((await test.studio.jobs.activity()).items).toEqual([]);
});

test("a charge without a driver waits an hour before the worker tries again", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = await task(test, provider, finished([], { charge: { state: "pending" } }));
	provider.tasks.set("task-1", finished([]));
	const original = provider.driver.id;
	provider.driver.id = "other";
	await test.after(30_000);
	provider.driver.id = original;
	await test.after(hour - 1);
	expect((await test.job(id)).charge?.state).toBe("pending");
	await test.after(1);
	expect((await test.job(id)).charge?.state).toBe("settled");
	expect(provider.checks).toEqual(["task-1", "task-1"]);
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
	test.stop();
	const closed = test.close();
	answered.resolve();
	await closed;
	await using restarted = await testStudio(provider, { directory: test.directory });
	expect(await restarted.job(id)).toMatchObject({ state: "running", task: "task-late" });
});
