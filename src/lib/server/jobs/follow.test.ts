import { expect, test } from "bun:test";
import { finished, first, hour, image, serve, task } from "../../../../tests/fixtures/jobs";
import { scriptedProvider, testStudio } from "../../../../tests/fixtures/studio";
import { ProviderError } from "../../core/driver";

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

test("a result without files is done and says so", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = await task(test, provider, finished([]));
	expect(await test.job(id)).toMatchObject({ state: "done", message: "Acme returned no file." });
});
