import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { finished, first, image, serve } from "../../../tests/fixtures/jobs";
import { leaksIn } from "../../../tests/fixtures/leaks";
import { databaseText } from "../../../tests/fixtures/storage";
import { scriptedProvider, testStudio } from "../../../tests/fixtures/studio";
import type { GalleryPage } from "../core/contract";
import { createListing } from "./library";

const ids = ({ items }: GalleryPage) => items.map(({ id }) => id);

test("Gallery pages by time and sequence across ties, new arrivals and a deleted cursor", async () => {
	await using test = await testStudio(scriptedProvider());
	const { gallery } = test.studio;
	const filters = { kind: "image", from: "2026-03-29", to: "2026-03-29" } as const;
	const start = new Date("2026-03-29T00:00:00").getTime();
	const end = new Date("2026-03-30T00:00:00").getTime();
	const files = Array.from({ length: 133 }, (_, index) => String(index));
	const add = (id: string, time: number, missing = 0) =>
		sql`(${id}, 0, 'a', 'm', 'Model', 'a.png', 'image/png', 'image', 1, ${missing}, ${time})`;
	const insert = sql`INSERT INTO asset
		(id, position, provider, model, title, name, type, kind, size, missing, saved_at) VALUES`;
	await test.storage.use((db) =>
		db.run(
			sql`${insert} ${sql.join(
				[
					...files.map((id) => add(id, start)),
					add("latest", end - 1),
					add("missing", end - 1, 1),
					add("early", start - 1),
					add("late", end),
				],
				sql`,`,
			)}`,
		),
	);

	const expected = ["latest", ...files.reverse()];
	const newest = await gallery.list({ filters });
	expect(ids(newest)).toEqual(expected.slice(0, 60));
	expect(newest.previous).toBeUndefined();
	const around = await gallery.list({ filters, around: expected[72] });
	expect(ids(around)).toEqual(expected.slice(42, 102));
	expect(ids(await gallery.list({ filters, before: around.previous }))).toEqual(
		expected.slice(0, 42),
	);
	expect(ids(await gallery.list({ filters, after: around.next }))).toEqual(expected.slice(102));
	expect(ids(await gallery.list({ filters, around: "late" }))).toEqual([]);
	expect(ids(await gallery.list({ filters, around: "0" }))).toEqual(expected.slice(-60));

	await test.storage.transaction(async (tx) => {
		await tx.run(sql`DELETE FROM asset WHERE id=${expected[59]}`);
		await tx.run(sql`${insert} ${add("new", end - 1)}`);
	});
	const middle = await gallery.list({ filters, after: newest.next });
	expect(ids(middle)).toEqual(expected.slice(60, 120));
	const oldest = await gallery.list({ filters, after: middle.next });
	expect(ids(oldest)).toEqual(expected.slice(120));
	expect(oldest.next).toBeUndefined();
	expect(ids(await gallery.list({ filters, before: middle.previous }))).toEqual([
		"new",
		...expected.slice(0, 59),
	]);
	expect(ids(await gallery.list({ filters, around: expected[59] }))).toEqual([]);
	// Refresh more than a page in one go, ignoring deleted, missing and out-of-range files.
	const refreshed = await gallery.list({
		filters,
		ids: [...expected, "missing", "early", "late", "latest"],
	});
	expect(ids(refreshed)).toEqual(expected.filter((id) => id !== expected[59]));
	expect(refreshed.previous).toBeUndefined();
	expect(refreshed.next).toBeUndefined();
});

test("files share one prompt scan and keep their own searchable metadata when the job goes", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider, { savePrompts: true });
	const { jobs, gallery } = test.studio;
	const empty = await jobs.activity();
	const job = await first(
		test.send({ prompt: "Seascape\nHidden lighthouse", size: "other words" }),
	);
	await test.studio.settled();
	provider.tasks.set(
		"task-1",
		finished([test.host("image", serve(image)), test.host("document", serve("<svg></svg>"))]),
	);
	await test.after(2000);
	const saved = await jobs.activity();
	expect(saved.files).not.toBe(empty.files);

	const filters = { model: "sKeTcH 1", provider: "acme", prompt: "LIGHTHOUSE" };
	const both = await gallery.list({ filters });
	expect(both.scanned).toBe(1);
	expect(await gallery.list({ filters, ids: ids(both) })).toEqual(both);
	expect(
		await gallery.list({ filters: { ...filters, kind: "image" }, ids: ids(both) }),
	).toMatchObject({
		items: [{ kind: "image", job }],
		scanned: 1,
		moreToScan: false,
	});
	expect(both.items.map(({ job, promptLine }) => [job, promptLine])).toEqual([
		[job, "Seascape"],
		[job, "Seascape"],
	]);
	expect(
		(await gallery.list({ filters: { ...filters, kind: "other" } })).items.map((item) => item.type),
	).toEqual(["image/svg+xml"]);
	expect(await gallery.list({ filters: { ...filters, kind: "video" } })).toMatchObject({
		items: [],
		scanned: 0,
	});
	expect(await gallery.list({ filters: { ...filters, prompt: "other words" } })).toMatchObject({
		items: [],
		scanned: 1,
	});
	const summaries = await jobs.list({ filters: { ...filters, state: "done", kind: "image" } });
	expect(summaries.items).toEqual((await jobs.list()).items);
	expect(summaries.items[0]?.files).toHaveLength(2);
	expect(await jobs.list({ filters: { ...filters, state: "failed" } })).toMatchObject({
		items: [],
		scanned: 0,
	});
	expect(
		JSON.stringify([
			both,
			summaries,
			await jobs.activity(),
			await test.studio.diagnostics.list({}),
		]),
	).not.toMatch(/lighthouse/i);
	expect(await databaseText(test.storage)).not.toMatch(/lighthouse/i);
	expect(
		await leaksIn(test.directory, { prompt: "Hidden lighthouse", query: filters.prompt }),
	).toEqual([]);
	expect((await jobs.activity()).files).toBe(saved.files);

	await jobs.act(job, "remove");
	const detached = await jobs.activity();
	expect(detached.files).not.toBe(saved.files);
	const kept = await gallery.list({ filters: { provider: "acme", model: "STUDIO/sketch:1" } });
	expect(ids(kept)).toEqual(ids(both));
	expect(kept.items.every((item) => !item.job && !item.promptLine)).toBe(true);
	expect(kept.deletion).not.toBe(both.deletion);
	expect(await gallery.list({ filters })).toMatchObject({ items: [], scanned: 0 });
	expect(ids(await gallery.list({ filters: { model: "%" } }))).toEqual([]);
	// Removing a file other than the newest one must still refresh other tabs.
	await gallery.remove(kept.items[1]?.id ?? "");
	const removed = await jobs.activity();
	expect(removed.latest).toEqual(detached.latest);
	expect(removed.files).not.toBe(detached.files);
});

test("an empty prompt batch still leads to older matches, and scans only saved jobs", async () => {
	await using test = await testStudio(scriptedProvider(), { maySubmit: () => false });
	const { jobs, preferences } = test.studio;
	const filters = { prompt: "reed" };
	await test.send({ prompt: "Reed in memory" });
	await preferences.set("savePrompts", true);
	const target = await first(test.send({ prompt: "A reed in the water" }));
	const other = await first(test.send({ prompt: "Water" }, { jobs: 20 }));
	await test.send({ prompt: "Water" }, { jobs: 20 });
	const firstPage = await jobs.list({ filters });
	expect(firstPage).toMatchObject({ items: [], scanned: 40, moreToScan: true });
	const last = await jobs.list({ filters, after: firstPage.next });
	expect(last).toMatchObject({ items: [{ job: target }], scanned: 1, moreToScan: false });
	expect(last.next).toBeUndefined();
	expect(await jobs.list({ filters, before: last.previous })).toEqual({
		...firstPage,
		moreToScan: false,
	});
	const refreshed = await jobs.list({ filters, ids: [target, other, "gone", target] });
	expect(refreshed).toEqual({
		items: last.items,
		deletion: last.deletion,
		scanned: 2,
		moreToScan: false,
	});
	await preferences.set("savePrompts", false);
	const gone = await jobs.list({ filters });
	expect(gone).toMatchObject({ items: [], scanned: 0 });
	expect(gone.deletion).not.toBe(firstPage.deletion);
	expect(await jobs.list({ filters, ids: [target] })).toEqual(gone);
});

test("a cancelled, locked or invalidated search stops before opening another request", async () => {
	await using test = await testStudio(scriptedProvider(), {
		maySubmit: () => false,
		savePrompts: true,
	});
	await test.send({ prompt: "water" }, { jobs: 3 });
	for (const stop of ["cancel", "lock", "delete"]) {
		const cancel = new AbortController();
		const lock = new AbortController();
		let deletion = crypto.randomUUID();
		let reads = 0;
		const search = createListing({
			view: "jobs",
			storage: test.storage,
			signal: lock.signal,
			requests: {
				deletion: () => deletion,
				async readKept() {
					reads++;
					if (stop === "cancel") cancel.abort();
					if (stop === "lock") lock.abort();
					if (stop === "delete") deletion = crypto.randomUUID();
					return { prompt: "water" };
				},
			},
			describe: async () => {
				throw new Error("A stale page was read.");
			},
		});
		await expect(search({ filters: { prompt: "water" } }, cancel.signal)).rejects.toMatchObject({
			status: 409,
		});
		expect(reads).toBe(1);
	}
});
