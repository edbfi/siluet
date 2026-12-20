import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { openDelivery } from "../services/gallery/original-delivery.fixture";
import { pairObservation } from "../services/queue/happywan-pair.fixture";
import { resultLinkStore } from "./job-result-links";
import { observed, pairLinks } from "./job-result-pair.fixture";
import { holdWanRedirects } from "./wan-disclosures";

const clip = "https://cdn.example.net/clip";
const frame = "https://cdn.example.net/frame";
const first = { url: clip, last_frame_url: frame };

test.each(["first write", "later write", "missing window", "damaged window", "missing slot"])(
	"a %s cannot reopen pair history on Refresh",
	async (mode) => {
		await using f = await openDelivery();
		const h = await pairLinks(f);
		if (mode !== "first write") await h.record(await pairObservation(first), true);
		if (mode.endsWith("write")) {
			await f.db.use((db) =>
				db.run(
					sql`CREATE TRIGGER blocked BEFORE INSERT ON job_result_link BEGIN SELECT RAISE(ABORT,'disk full'); END`,
				),
			);
			await h.record(await pairObservation({ url: `${clip}/failed` }), mode === "first write");
			await f.db.use((db) => db.run(sql`DROP TRIGGER blocked`));
		} else if (mode === "missing window") {
			await f.db.use(async (db) => {
				await db.run(sql`DELETE FROM job_result_link`);
				await db.run(sql`DELETE FROM job_result_window`);
			});
		} else if (mode === "damaged window") {
			await f.db.use((db) => db.run(sql`UPDATE job_result_window SET history='[]'`));
		} else await f.db.use((db) => db.run(sql`DELETE FROM job_result_link WHERE position=1`));
		await f.restart();
		await h.record(await pairObservation({ url: `${clip}/new`, last_frame_url: `${clip}/failed` }));
		const retained = mode === "later write" || mode === "missing slot";
		if (mode === "damaged window") {
			let samples = 0;
			const clock = resultLinkStore(
				f.db,
				() => (++samples === 1 ? observed : Infinity),
				() => true,
			);
			expect((await h.metadata(clock)).map((link) => link.state)).toEqual([
				"unavailable",
				"unavailable",
			]);
		}
		expect((await h.disclose(1))?.url).toBe(mode === "later write" ? clip : undefined);
		expect((await h.disclose(2))?.url).toBe(retained ? frame : undefined);
		if (mode === "later write") {
			const earlier = observed + 3000;
			await h.record(await pairObservation(first, earlier));
			expect((await h.disclose(1))?.deadline).toBe(earlier);
			await f.restart();
			await h.record(await pairObservation({ last_frame_url: `${clip}/failed` }));
			expect((await h.disclose(2))?.url).toBe(frame);
			h.state.time = earlier;
			expect(await h.disclose(1)).toBeNull();
			expect(await h.disclose(2)).toBeNull();
		}
	},
);

test.each(["before", "during"])(
	"the first frame arriving %s video overflow remains distinct across restart",
	async (arrival) => {
		await using f = await openDelivery();
		const h = await pairLinks(f);
		for (let i = 1; i <= 32; i++)
			await h.record(
				await pairObservation({
					url: clip + i,
					...(arrival === "before" && { last_frame_url: frame }),
				}),
				i === 1,
			);
		const before = await h.metadata();
		if (arrival === "during") {
			await h.record(await pairObservation({ url: clip + 33, last_frame_url: frame }));
			expect((await h.disclose(2))?.url).toBe(frame);
		} else {
			await h.record(await pairObservation({ url: clip + 33 }, observed + 3000));
			expect(await h.metadata()).toEqual(before);
		}
		expect((await h.disclose(1))?.url).toBe(clip + 32);
		await f.restart();
		await h.record(await pairObservation({ url: clip + 1, last_frame_url: clip + 33 }));
		expect((await h.disclose(1))?.url).toBe(clip + 1);
		expect((await h.disclose(2))?.url).toBe(frame);
	},
);

test("pair links cannot be written or disclosed after a clock rollback", async () => {
	await using f = await openDelivery();
	const h = await pairLinks(f);
	await h.record(await pairObservation(first), true);
	h.state.time = Infinity;
	expect(await h.metadata()).toEqual([]);
	h.state.time = observed - 1;
	expect(await h.disclose(1)).toBeNull();
	h.state.time = observed + 10;
	let samples = 0;
	const rollback = resultLinkStore(
		f.db,
		() => (++samples === 1 ? h.state.time : observed - 1),
		() => true,
	);
	await h.record(await pairObservation({ url: `${clip}/late` }), false, rollback);
	expect((await h.disclose(1))?.url).toBe(clip);
});

test("an older pair observation cannot shorten the live window or displace its links", async () => {
	await using f = await openDelivery();
	const h = await pairLinks(f);
	await h.record(await pairObservation(first), true);
	const before = await h.metadata();
	const stale = await pairObservation({ url: `${clip}/late` }, observed + 3000);
	await f.db.use((db) =>
		db.transaction((tx) => h.store().recordPair(tx, h.job, stale, observed - 1, false)),
	);
	expect(await h.metadata()).toEqual(before);
});

test("video disclosure stops if the final clock rolls back past a newer frame", async () => {
	await using f = await openDelivery();
	const h = await pairLinks(f);
	await h.record(await pairObservation(first), true);
	h.state.time += 1000;
	await h.record(await pairObservation({ last_frame_url: `${frame}/new` }));
	expect((await h.disclose(2))?.url).toBe(`${frame}/new`);
	let samples = 0;
	const rollback = resultLinkStore(
		f.db,
		() => (++samples < 3 ? h.state.time : h.state.time - 1),
		() => true,
	);
	expect(await h.disclose(1, "primary", rollback)).toBeNull();
	expect((await h.disclose(1))?.url).toBe(clip);
});

test.each([{ last_frame_url: `${clip}#jpeg` }, { fallback_last_frame_url: `${frame}#duplicate` }])(
	"a rejected partial Refresh cannot shorten the pair window for %o",
	async (item) => {
		await using f = await openDelivery();
		const h = await pairLinks(f);
		await h.record(await pairObservation(first), true);
		const video = `${clip}/new`;
		await h.record(await pairObservation({ url: video }));
		const before = await h.metadata();
		const early = observed + 3000;
		await h.record(await pairObservation(item, early));
		h.state.time = early;
		await h.store().sweep();
		await f.restart();
		expect(await h.metadata()).toEqual(before);
		expect((await h.disclose(1))?.url).toBe(video);
		expect((await h.disclose(2))?.url).toBe(frame);
	},
);

test("an empty first completion still bounds later pair links", async () => {
	await using f = await openDelivery();
	const h = await pairLinks(f);
	const early = observed + 3000;
	await h.record(await pairObservation({}, early), true);
	await f.restart();
	h.state.time = observed - 1;
	await h.record(await pairObservation(first, observed + 1000));
	h.state.time = observed;
	expect(await h.disclose(1)).toBeNull();
	expect(await h.disclose(2)).toBeNull();
	await h.record(await pairObservation(first));
	expect(await h.disclose(1)).toMatchObject({ url: clip, deadline: early });
	expect(await h.disclose(2)).toMatchObject({ url: frame, deadline: early });
});

test("a clock jump while checking the retained primary cannot admit its duplicate alternate", async () => {
	await using f = await openDelivery();
	const h = await pairLinks(f);
	const end = observed + 60000;
	await h.record(await pairObservation(first, end), true);
	const before = await h.metadata();
	let samples = 0;
	const rollback = resultLinkStore(
		f.db,
		() => (++samples === 4 ? end : observed),
		() => true,
	);
	// Cancellation must not attempt a failure cutoff that could abort the outer status write.
	await f.db.use((db) =>
		db.run(
			sql`CREATE TRIGGER blocked BEFORE INSERT ON job_result_cutoff BEGIN SELECT RAISE(ABORT,'disk full'); END`,
		),
	);
	await h.record(await pairObservation({ fallback_url: clip }, observed + 3000), false, rollback);
	expect(await h.metadata()).toEqual(before);
	expect(await h.disclose(1, "alternate")).toBeNull();
});

test("a held primary cannot be admitted as an alternate during Refresh", async () => {
	await using f = await openDelivery();
	const h = await pairLinks(f);
	await h.record(await pairObservation(first), true);
	const finish = holdWanRedirects(f.db, h.job.id);
	try {
		await h.record(await pairObservation({ fallback_url: clip }));
	} finally {
		finish();
	}
	expect(await h.disclose(1, "alternate")).toBeNull();
	expect((await h.disclose(1))?.url).toBe(clip);
});

test("a video-only Refresh preserves the invalid frame until it is supplied", async () => {
	await using f = await openDelivery();
	const h = await pairLinks(f);
	await h.record(await pairObservation({ url: clip, last_frame_url: null }), true);
	const frameState = async () => (await h.metadata()).find((file) => file.position === 2)?.state;
	expect(await frameState()).toBe("invalid");
	await h.record(await pairObservation({ url: `${clip}/new` }));
	expect(await frameState()).toBe("invalid");
	await h.record(await pairObservation({ last_frame_url: frame }));
	expect(await frameState()).toBe("available");
});
