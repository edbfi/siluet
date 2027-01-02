import { expect, test } from "bun:test";
import { finished, first, hour, task } from "../../../../tests/fixtures/jobs";
import { scriptedProvider, testStudio } from "../../../../tests/fixtures/studio";
import { ProviderError } from "../../core/driver";

test("a throttled lookup holds off task and charge checks until the same deadline", async () => {
	const provider = scriptedProvider({ find: true });
	await using test = await testStudio(provider);
	const pending = await task(test, provider, finished([], { charge: { state: "pending" } }));
	provider.tasks.set("task-1", finished([]));
	let lookups = 0;
	provider.driver.find = async () => {
		if (++lookups === 1) throw new ProviderError("throttled", "Later", 40_000);
		return "found";
	};
	provider.answers.push(() => ({ outcome: "unknown", message: "" }));
	const lost = await first(test.send({ prompt: "Lost" }, { operation: "referenced" }));
	await test.studio.settled();
	await test.after(2000);
	expect(lookups).toBe(1);

	await test.send({ prompt: "Running" });
	await test.studio.settled();
	await test.after(39_999);
	expect(provider.checks).toEqual(["task-1"]);
	expect(lookups).toBe(1);
	expect((await test.job(pending)).state).toBe("done");

	await test.after(1);
	expect(lookups).toBe(2);
	expect((await test.job(lost)).task).toBe("found");
	expect((await test.job(pending)).charge?.state).toBe("settled");
	expect(provider.checks).toContain("task-3");
	expect(provider.submissions).toHaveLength(3);
});

test("only consecutive refusals of the current key prevent a task from finishing alone", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	await test.send({ prompt: "Running" });
	await test.studio.settled();
	const refused = new ProviderError("unauthorized", "Refused");
	const leaving = () => test.studio.jobs.atLeaving(hour);
	provider.tasks.set("task-1", refused);
	await test.after(2000);
	await test.after(2000);
	provider.tasks.set("task-1", { state: "running" });
	await test.after(2000);
	provider.tasks.set("task-1", refused);
	await test.after(2000);
	await test.after(2000);
	expect(await leaving()).toMatchObject({ running: 1, later: 0 });
	await test.after(2000);
	expect(await leaving()).toMatchObject({ running: 0, later: 1 });
	await test.studio.providerKeys.connect(provider.driver, "key-two");
	expect(await leaving()).toMatchObject({ running: 1, later: 0 });
});
