import { expect, test } from "bun:test";
import {
	finished,
	first,
	gallery,
	hour,
	image,
	needsMask,
	serve,
	task,
} from "../../../../tests/fixtures/jobs";
import { attachmentId, scriptedProvider, testStudio } from "../../../../tests/fixtures/studio";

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

test("an unsent continuation gives its task back on cancellation or a missing file", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const parent = await task(test, provider, needsMask("task-1"));
	for (const cancel of [true, false]) {
		const input = { task_id: "task-1", mask_url: attachmentId() };
		const child = await first(test.send(input, { operation: "mask", continues: parent }));
		await test.studio.settled();
		expect((await test.job(parent)).next).toBeUndefined();
		if (cancel) await test.studio.jobs.act(child, "cancel");
		else await test.after(10 * 60_000);
		expect((await test.job(child)).state).toBe("not-sent");
		expect((await test.job(parent)).next?.operation).toBe("mask");
	}
	expect(provider.submissions).toHaveLength(1);
});
