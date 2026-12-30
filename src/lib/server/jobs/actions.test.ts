import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { finished, first, hour, image, serve, task } from "../../../../tests/fixtures/jobs";
import { scriptedProvider, testStudio } from "../../../../tests/fixtures/studio";

test("an unsent job can be cancelled, a sent one cannot", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const { jobs } = await test.send({ prompt: "Many" }, { jobs: 5 });
	await test.studio.settled();
	const states = await Promise.all(jobs.map(async (id) => [id, (await test.job(id)).state]));
	const waiting = states.filter(([, state]) => state === "waiting").map(([id]) => id ?? "");
	expect(waiting).toHaveLength(2);
	await test.studio.jobs.act(waiting[0] ?? "", "cancel");
	const { items } = await test.studio.jobs.activity();
	expect(items.map(({ job }) => job)).not.toContain(waiting[0] ?? "");
	const sent = states.find(([, state]) => state === "running")?.[0] ?? "";
	await expect(test.studio.jobs.act(sent, "cancel")).rejects.toThrow("no longer possible");
	await test.after(hour);
	expect(provider.submissions).toHaveLength(4);
	expect(await test.job(waiting[0] ?? "")).toMatchObject({
		state: "not-sent",
		message: "Cancelled.",
	});
});

test("a cancel at any moment either stops the request or is refused", async () => {
	const provider = scriptedProvider();
	provider.driver.limits.submit = { count: 1000, perMs: 1000 };
	await using test = await testStudio(provider);
	const outcomes = new Set<boolean>();
	for (let turns = 0; turns < 120; turns++) {
		const sent = provider.submissions.length;
		const id = await first(test.send({ prompt: "Race" }));
		// Short and longer pauses, so the cancel lands before, during and after each step of the worker.
		for (let turn = 0; turn < turns / 4; turn++)
			await (turns % 2 ? Promise.resolve() : new Promise(setImmediate));
		const cancelled = await test.studio.jobs.act(id, "cancel").then(
			() => true,
			() => false,
		);
		await test.studio.settled();
		outcomes.add(cancelled);
		expect(provider.submissions.length - sent).toBe(cancelled ? 0 : 1);
		expect((await test.job(id)).state).toBe(cancelled ? "not-sent" : "running");
	}
	expect(outcomes).toEqual(new Set([true, false]));
});

test("a cancel that was allowed a moment ago is refused once the request has left", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const { providerKeys, jobs } = test.studio;
	const { credential } = providerKeys;
	let id = "";
	let cancel: Promise<unknown> | undefined;
	// The cancel reads the job just before the worker claims it, and acts just after.
	providerKeys.credential = (provider) => {
		const found = credential(provider);
		if (id) cancel ??= jobs.act(id, "cancel").catch((error: Error) => error.message);
		return found;
	};
	id = await first(test.send({ prompt: "Race" }));
	await test.studio.settled();
	expect(await cancel).toContain("no longer possible");
	expect(provider.submissions).toHaveLength(1);
	expect((await test.job(id)).state).toBe("running");
});

test("a removed job leaves its files in Gallery and nothing else", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = await task(test, provider, finished([test.host("a", serve(image))]));
	await test.studio.jobs.act(id, "remove");
	expect(await test.studio.jobs.detail(id)).toBeNull();
	const { items } = await test.studio.gallery.list();
	expect(items).toHaveLength(1);
	expect(items[0]?.job).toBeUndefined();
	expect(await readdir(join(test.directory, "requests"))).toEqual([]);
});
