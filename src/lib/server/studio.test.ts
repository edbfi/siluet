import { expect, spyOn, test } from "bun:test";
import { rm } from "node:fs/promises";
import { publish, scriptedProvider, sketchModel, testStudio } from "../../../tests/fixtures/studio";
import { withIndex } from "./catalog/catalog.fixture";

const commit = "c".repeat(40);
const newest = "/repos/edbfi/siluet/commits/catalog";
const event = async ({ studio }: Awaited<ReturnType<typeof testStudio>>) => {
	const { events } = await studio.diagnostics.list({});
	return events.find(({ type }) => type === "catalog.refresh")?.message;
};

test("a newer model list is fetched after the start, used for the next Send and kept", async () => {
	const provider = scriptedProvider();
	const models = [{ ...sketchModel, title: "Sketch 1 renamed" }];
	const files = withIndex(
		{ "acme/models.json": JSON.stringify({ provider: "acme", models }) },
		"2026-01-02T00:00:00.000Z",
	);
	const pages = Object.entries(files).map(([path, body]) =>
		publish(`/edbfi/siluet/${commit}/${path}`, () => new Response(body)),
	);
	const directory = await (async () => {
		const asked = Promise.withResolvers<void>();
		const answer = Promise.withResolvers<void>();
		using _tip = publish(newest, async () => {
			asked.resolve();
			await answer.promise;
			return new Response(commit);
		});
		const test = await testStudio(provider);
		// The studio is open and works while GitHub has not answered yet.
		await asked.promise;
		expect(test.studio.catalog.models).toHaveLength(3);
		answer.resolve();
		while (!(await event(test))) await Bun.sleep(1);
		expect(await event(test)).toBe("Siluet has a newer model list.");
		const { jobs } = await test.send({ prompt: "A harbour" });
		expect(await test.job(jobs[0] ?? "")).toMatchObject({ title: "Sketch 1 renamed" });
		await test.studio.close();
		return test.directory;
	})();
	for (const page of pages) page[Symbol.dispose]();
	{
		await using again = await testStudio(provider, { directory });
		expect(again.studio.catalog.models).toHaveLength(1);
	}
	await rm(directory, { recursive: true, force: true });
});

test("closing does not wait for GitHub", async () => {
	const asked = Promise.withResolvers<void>();
	using _tip = publish(newest, () => {
		asked.resolve();
		return new Promise<Response>(() => {});
	});
	const test = await testStudio(scriptedProvider());
	await asked.promise;
	await test.studio.close();
	await rm(test.directory, { recursive: true, force: true });
});

test("a studio that stays open asks for a newer model list every day", async () => {
	let asked = 0;
	using _tip = publish(newest, () => {
		asked++;
		return new Response("", { status: 503 });
	});
	const timers = spyOn(globalThis, "setInterval");
	try {
		await using test = await testStudio(scriptedProvider());
		// A refresh that is still under way would take in the next one.
		while (!(await event(test))) await Bun.sleep(1);
		const daily = timers.mock.calls.filter(([, ms]) => ms === 24 * 60 * 60_000);
		expect(daily).toHaveLength(1);
		for (const [askAgain] of daily) (askAgain as () => void)();
		while (asked < 2) await Bun.sleep(1);
	} finally {
		timers.mockRestore();
	}
});
