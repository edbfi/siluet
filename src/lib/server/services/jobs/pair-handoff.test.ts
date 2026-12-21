import { expect, test } from "bun:test";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { providerKeyFilename } from "../../db/provider-key";
import { providerStore } from "../../db/provider-store";
import { now, openDelivery } from "../gallery/original-delivery.fixture";
import { pairFiles } from "../queue/happywan-pair.fixture";
import { setup } from "./pair-handoff.fixture";
import { createResultExpiry } from "./result-expiry";

test("first pair handoff survives replacement and shares the shorter Save deadline", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { jobs, controls, id } = h;
	await h.refresh();
	expect(controls.wakes).toEqual([id]);
	const frame = await h.claim(2);
	const video = await h.claim(1);
	controls.item = {
		url: "https://cdn.example.net/other",
		last_frame_url: "https://cdn.example.net/new",
	};
	await h.refresh();
	expect(controls.wakes).toEqual([id]);
	controls.expiry = now + 120000;
	await h.refresh();
	expect(controls.wakes).toEqual([id, id]);
	expect([...controls.timers.values()]).toEqual([controls.expiry]);
	const got: unknown[] = [];
	const start = (source: unknown) => {
		got.push(source);
	};
	await jobs.startPair?.({ ...video, token: frame.token }, start);
	await jobs.startPair?.({ ...frame, generation: 2 }, start);
	await jobs.startPair?.({ ...frame, claimedAt: frame.claimedAt - 1 }, start);
	await jobs.startPair?.({ ...frame, job: { ...frame.job, task_id: "other" } }, start);
	const changed = { ...frame, token: video.token };
	const action = jobs.startPair?.(changed, start);
	changed.position = 1;
	await action;
	expect(got).toBeEmpty();
	await Promise.all([jobs.startPair?.(frame, start), jobs.startPair?.(frame, start)]);
	await expect(
		jobs.startPair?.(video, async (source) => {
			start(source);
			await f.db.use(async () => {});
			throw Error("writer failed");
		}),
	).rejects.toThrow("writer failed");
	expect(controls.timers.size).toBe(0);
	expect(got).toEqual(
		[pairFiles.last_frame_url, pairFiles.url].map((url) => ({
			url,
			expiresAt: controls.expiry,
			observedAt: now + 15000,
		})),
	);
	expect(controls.reads).toBe(3);
	await jobs.close();
});

test.each([
	"disabled",
	"expired",
	"clock",
	"pause",
	"unlisted",
	"key",
	"sibling",
	"release",
	"closed",
	"restart",
] as const)("pair handoff refuses %s", async (mode) => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { jobs, controls } = h;
	await h.refresh();
	const frame = await h.claim(2);
	if (mode === "disabled") controls.enabled = false;
	if (mode === "expired") {
		expect([...controls.timers.values()]).toEqual([controls.expiry]);
		controls.time = controls.expiry;
		for (const run of [...controls.timers.keys()]) await run();
		expect(controls.timers.size).toBe(0);
		controls.time--;
	}
	if (mode === "clock") controls.time--;
	if (mode === "pause")
		await f.db.use((db) => db.run(sql`UPDATE image_job SET pause_reason='unknown-status'`));
	if (mode === "unlisted") await f.db.use((db) => db.run(sql`DELETE FROM provider_inventory`));
	if (mode === "key")
		await providerStore(f.db).save("toapis", "replacement", controls.time, false, 1);
	if (mode === "sibling")
		await f.db.use((db) => db.run(sql`DELETE FROM gallery_pair_member WHERE position=1`));
	if (mode === "release") expect(await h.saves.releasePairStaged(frame)).toBe(true);
	if (mode === "closed" || mode === "restart") await jobs.close();
	const target = mode === "restart" ? h.tracking() : jobs;
	expect(target.startPair).toBeFunction();
	await target.startPair?.(frame, () => {
		f.calls.push("source");
	});
	expect(f.calls).toBeEmpty();
	expect(controls.reads).toBe(1);
	await target.close();
	expect(controls.timers.size).toBe(0);
});

test("an earlier expiry wakes an active writer after consumption, never handing it another URL", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { controls, jobs, id } = h;
	const { last_frame_url, ...noFrame } = pairFiles;
	controls.item = noFrame;
	await h.refresh();
	const clip = await h.claim(1);
	const sources: string[] = [];
	await jobs.startPair?.(clip, (source) => {
		sources.push(source.url);
	});
	controls.item = pairFiles;
	controls.expiry = now + 120000;
	await h.refresh();
	expect(controls.wakes).toEqual([id, id]);
	await jobs.startPair?.(clip, (source) => {
		sources.push(source.url);
	});
	expect(sources).toEqual([pairFiles.url]);
	await jobs.close();
});

test("an armed pair still wakes for expiry during the completion transaction", async () => {
	await using f = await openDelivery();
	const { controls, id, refresh, jobs } = await setup(f);
	controls.afterRead = (row) => {
		if (row && typeof row === "object" && "state" in row && row.state === "completed")
			controls.time = controls.expiry;
	};
	await refresh();
	expect(controls.time).toBe(controls.expiry);
	expect(controls.wakes).toEqual([id]);
	await jobs.close();
});

test("the original key must remain readable through the handoff", async () => {
	await using f = await openDelivery();
	const { controls, refresh, claim, jobs } = await setup(f);
	await refresh();
	const frame = await claim(2);
	const path = join(f.db.directory, providerKeyFilename);
	let withdrawn = false;
	controls.afterRead = () => {
		withdrawn = true;
		chmodSync(path, 0o640);
	};
	try {
		await jobs.startPair?.(frame, () => {
			f.calls.push("source");
		});
		expect(withdrawn).toBe(true);
		expect(f.calls).toBeEmpty();
		controls.afterRead = () => {
			controls.time = controls.expiry;
		};
		const start = () =>
			jobs.startPair?.(frame, () => {
				f.calls.push("late");
			});
		await start();
		expect(controls.time).toBe(controls.expiry);
		controls.afterRead = () => {};
		chmodSync(path, 0o600);
		controls.time--;
		await start();
		expect(f.calls).toBeEmpty();
	} finally {
		chmodSync(path, 0o600);
		await jobs.close();
	}
});

test("a shorter Refresh deadline expires a frame in backoff and the waiting video without another read", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { controls, id, saves } = h;
	await h.refresh();
	const frame = await h.claim(2);
	frame.releaseWriter();
	expect(await saves.settlePairStaged(frame, () => controls.time)).toMatchObject({
		kind: "deferred",
	});
	controls.expiry = controls.time + 15000;
	await h.refresh();
	expect(controls.wakes).toEqual([id, id]);
	expect(await saves.expirePairStaged(id, controls.time)).toBe(2);
	expect(
		await f.db.use((db) =>
			db.all(
				sql`SELECT position,tries,hold,json_extract(details,'$.reason') AS reason FROM gallery_pair_member ORDER BY position`,
			),
		),
	).toEqual([
		{ position: 1, tries: 0, hold: "failed", reason: "expired" },
		{ position: 2, tries: 1, hold: "failed", reason: "expired" },
	]);
	await h.reopen();
	await h.jobs.recoverPair?.(id);
	expect(controls.reads).toBe(2);
	await h.jobs.close();
});

test("an idle expiry scheduler sweeps the pair at a shorter frame-only Refresh deadline", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { controls } = h;
	const timers = new Map<number, () => Promise<void>>();
	const expiry = createResultExpiry(
		f.db,
		() => controls.time,
		(run, delay) => {
			const at = controls.time + delay;
			timers.set(at, run);
			return () => timers.delete(at);
		},
	);
	const changes: Promise<void>[] = [];
	controls.linksChanged = () => changes.push(expiry.changed());
	const remaining = () =>
		f.db.use((db) =>
			db.get(sql`SELECT count(ciphertext) AS links,
		(SELECT count(*) FROM job_result_window) AS windows FROM job_result_link`),
		);
	try {
		await expiry.start();
		expect(timers.size).toBe(0);
		await h.refresh();
		expect(await remaining()).toEqual({ links: 4, windows: 1 });
		await Promise.all(changes);
		expect([...timers.keys()]).toEqual([controls.expiry]);
		await h.refresh();
		expect(changes).toHaveLength(1);
		controls.item = { last_frame_url: pairFiles.last_frame_url };
		controls.expiry -= 100000;
		await h.refresh();
		await Promise.all(changes);
		expect(changes).toHaveLength(2);
		expect(controls.wakes).toEqual([h.id]);
		expect([...timers.keys()]).toEqual([controls.expiry]);
		controls.time = controls.expiry;
		await timers.get(controls.expiry)?.();
		expect(await remaining()).toEqual({ links: 0, windows: 0 });
	} finally {
		await h.jobs.close();
		await expiry.close();
	}
});
