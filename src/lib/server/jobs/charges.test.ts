import { expect, test } from "bun:test";
import { finished, first, hour, task } from "../../../../tests/fixtures/jobs";
import { scriptedProvider, testStudio } from "../../../../tests/fixtures/studio";
import { loadStudioPage } from "../pages";

test("a charge that comes late is followed for a day, apart from the job", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const pending = finished([], { charge: { state: "pending" } });
	const id = await task(test, provider, pending);
	expect(await test.job(id)).toMatchObject({ state: "done", charge: { state: "pending" } });
	expect((await test.studio.jobs.activity()).charging).toEqual([id]);
	provider.tasks.set("task-1", finished([]));
	await test.after(30_000);
	expect((await test.job(id)).charge).toEqual({ state: "settled", amount: 4, currency: "credits" });
	expect((await test.studio.jobs.activity()).charging).toEqual([]);
	const checks = provider.checks.length;
	await test.after(hour);
	expect(provider.checks).toHaveLength(checks);

	const never = await task(test, provider, { state: "failed", message: "It broke." });
	expect(await test.job(never)).toMatchObject({ state: "failed", message: "It broke." });
	await test.after(25 * hour);
	expect((await test.job(never)).charge).toEqual({ state: "unavailable" });
});

test("a charge that was settled while the task ran is kept when the last reply has none", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const settled = { state: "settled", amount: 4, currency: "credits" } as const;
	const id = await task(test, provider, { state: "running", charge: settled });
	provider.tasks.set("task-1", finished([], { charge: undefined }));
	await test.after(2000);
	expect(await test.job(id)).toMatchObject({ state: "done", charge: settled });
	const checks = provider.checks.length;
	await test.after(hour);
	expect(provider.checks).toHaveLength(checks);

	// A last reply that calls it pending is followed, and the known charge stays until there is another.
	const other = await task(test, provider, { state: "running", charge: settled });
	provider.tasks.set("task-2", finished([], { charge: { state: "pending" } }));
	await test.after(25 * hour);
	await test.after(hour);
	expect((await test.job(other)).charge).toEqual(settled);
});

test("a charge that can be compared with the estimate is not replaced by one that cannot", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const credits = { state: "settled", amount: 6, currency: "credits" } as const;
	const dollars = { state: "settled", amount: 0.03, currency: "USD" } as const;
	const running = await task(test, provider, { state: "running", charge: dollars });
	expect((await test.job(running)).charge).toEqual(dollars);
	for (const charge of [credits, dollars]) {
		provider.tasks.set("task-1", { state: "running", charge });
		await test.after(2000);
		expect((await test.job(running)).charge).toEqual(credits);
	}
	provider.tasks.set("task-1", finished([], { charge: dollars }));
	await test.after(2000);
	expect(await test.job(running)).toMatchObject({ state: "done", charge: credits });
});

test("a price that twice did not match the charge is not shown until the next catalog", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const charged = (amount: number) =>
		finished([], { charge: { state: "settled", amount, currency: "credits" } });
	const price = async () =>
		(await loadStudioPage(test.studio, "image")).models.find((m) => m.operation === "generate")
			?.price;
	/** Whether an open page would read the models again. */
	const isBehind = async (version: string) =>
		(await test.studio.jobs.activity()).catalog !== version;
	const { version } = await loadStudioPage(test.studio, "image");
	const shown = await price();
	expect(shown?.rule).toBeDefined();

	await task(test, provider, charged(4));
	await task(test, provider, {
		state: "failed",
		charge: { state: "settled", amount: 0, currency: "credits" },
	});
	const removed = await task(test, provider, charged(6));
	await test.studio.jobs.act(removed, "remove");
	expect(await price()).toEqual(shown);

	// The second one settles only after the job has ended.
	const late = await task(test, provider, finished([], { charge: { state: "pending" } }));
	expect(await price()).toEqual(shown);
	expect(await isBehind(version)).toBe(false);
	provider.tasks.set((await test.job(late)).task ?? "", charged(6));
	await test.after(30_000);
	const doubted = await price();
	expect(doubted?.rule).toBeUndefined();
	expect(doubted?.text).toContain("did not match");
	expect(doubted?.text).toEndWith("4 credits");
	expect(await isBehind(version)).toBe(true);
	expect(await isBehind((await loadStudioPage(test.studio, "image")).version)).toBe(false);
	const next = await test.studio.jobs.unreliablePrices("2026-01-03T00:00:00.000Z");
	expect(next.size).toBe(0);
});

test("an estimate from an earlier catalog says nothing about the prices of this one", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const catalogBuiltAt = "2025-12-31T00:00:00.000Z";
	const estimate = { known: true, amount: 0.02, currency: "USD", basis: "list" } as const;
	for (const task of ["task-1", "task-2"]) {
		const charge = { state: "settled", amount: 0.05, currency: "USD" } as const;
		provider.tasks.set(task, finished([], { charge }));
		const id = await first(test.send({ prompt: "A boat" }, { estimate, catalogBuiltAt }));
		await test.studio.settled();
		await test.after(2000);
		expect(await test.job(id)).toMatchObject({ state: "done", estimate, charge });
	}
	expect((await test.studio.jobs.unreliablePrices(test.studio.catalog.builtAt)).size).toBe(0);
	expect((await test.studio.jobs.unreliablePrices(catalogBuiltAt)).size).toBe(1);
});
