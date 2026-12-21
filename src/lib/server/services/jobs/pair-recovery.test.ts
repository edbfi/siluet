import { expect, test } from "bun:test";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { stagePairIntent } from "../../db/pair-intent.fixture";
import { providerKeyFilename } from "../../db/provider-key";
import { createGallery } from "../gallery/gallery";
import { type DeliveryFixture, openDelivery } from "../gallery/original-delivery.fixture";
import { pairFiles } from "../queue/happywan-pair.fixture";
import { setup } from "./pair-handoff.fixture";

const recovered = {
	url: "https://cdn.example.net/reopened.mp4",
	last_frame_url: "https://cdn.example.net/reopened.jpg",
};
function positions(f: DeliveryFixture) {
	return f.db.use((db) =>
		db.all(sql`SELECT m.position,m.due,m.outcome,m.tries,json_extract(m.details,'$.retryUntil') AS cutoff,s.position AS rank,s.attempt,s.bytes
 FROM gallery_pair_member m LEFT JOIN gallery_staging s ON m.job_id=s.job_id AND s.media_position=m.position ORDER BY m.position`),
	);
}

test.each([1, 2] as const)(
	"one recovery observation after restart with position %d ready first",
	async (first) => {
		await using f = await openDelivery();
		const h = await setup(f);
		const { id, controls } = h;
		await h.refresh();
		const initial = await positions(f);
		controls.time += 15000;
		await h.jobs.recoverPair?.(id);
		expect(controls.reads).toBe(1);
		await h.reopen();
		controls.item = recovered;
		const observedAt = controls.time;
		await Promise.all([h.jobs.recoverPair?.(id), h.jobs.recoverPair?.(id)]);
		expect(controls.reads).toBe(2);
		expect(await positions(f)).toEqual(initial);
		const got: unknown[] = [];
		for (const slot of [first, first === 1 ? 2 : 1] as const) {
			const request = await h.claim(slot, (p) => p === slot);
			await h.jobs.startPair?.(request, (value) => {
				got.push(value);
			});
			expect(got.at(-1)).toEqual({
				url: slot === 1 ? recovered.url : recovered.last_frame_url,
				expiresAt: controls.expiry,
				observedAt,
			});
			expect(await h.saves.releasePairStaged(request)).toBe(true);
			controls.time += 15000;
			await h.jobs.recoverPair?.(id);
		}
		expect(got).toHaveLength(2);
		expect(controls.reads).toBe(2);
		expect(await positions(f)).toEqual(initial);
		expect(
			await f.db.use((db) => db.all(sql`SELECT provider,kind,started FROM provider_start`)),
		).toEqual([{ provider: "toapis", kind: "query", started: observedAt }]);
		await h.jobs.close();
	},
);

test.each(["originally missing", "newly missing", "invalid", "unusable", "temporary", "conflict"])(
	"recovery keeps each position independent: %s",
	async (mode) => {
		await using f = await openDelivery();
		const h = await setup(f);
		const { controls, id } = h;
		if (mode === "originally missing") controls.item = { url: pairFiles.url };
		await h.refresh();
		await h.reopen();
		controls.temporary = mode === "temporary";
		const cutoff = controls.expiry - 60000;
		if (controls.temporary)
			await f.db.use((db) =>
				db.run(
					sql`UPDATE gallery_pair_member SET details=${JSON.stringify({ retryUntil: cutoff })} WHERE position=2`,
				),
			);
		controls.item =
			mode === "originally missing"
				? recovered
				: mode === "unusable"
					? {}
					: mode === "conflict"
						? { ...recovered, task_id: "crossed" }
						: {
								url: recovered.url,
								fallback_last_frame_url: pairFiles.fallback_last_frame_url,
								...(mode === "invalid" ? { last_frame_url: null } : {}),
							};
		await h.jobs.recoverPair?.(id);
		expect(controls.reads).toBe(2);
		const rows = await positions(f);
		if (mode === "conflict") {
			expect(await f.db.use((db) => db.get(sql`SELECT pause_reason FROM image_job`))).toMatchObject(
				{ pause_reason: "unknown-status" },
			);
			expect(rows).toMatchObject([{ outcome: "pending" }, { outcome: "pending" }]);
		} else if (mode === "temporary" || mode === "unusable") {
			expect(rows[1]).toMatchObject({ cutoff: controls.temporary ? cutoff : controls.expiry });
			expect(await h.saves.stagedPairs(controls.time, () => controls.time)).toBeEmpty();
			expect(rows).toMatchObject(
				[1, 2].map((position) => ({ position, rank: null, due: null, tries: 0 })),
			);
		} else {
			expect(rows[1]).toMatchObject({
				outcome: mode === "invalid" ? "failed" : "missing",
				due: null,
				rank: null,
				tries: 0,
			});
			const video = await h.claim(1);
			const urls: string[] = [];
			await h.jobs.startPair?.(video, (source) => {
				urls.push(source.url);
			});
			expect(urls).toEqual([recovered.url]);
		}
		await h.jobs.close();
	},
);

test.each(["status", "recovery", "expired recovery"])(
	"concurrent %s owns only its own read permission",
	async (first) => {
		await using f = await openDelivery();
		const h = await setup(f);
		const { controls, id } = h;
		await h.refresh();
		await h.reopen();
		if (first === "expired recovery") {
			controls.time = controls.expiry;
			await Promise.all([h.jobs.recoverPair?.(id), h.jobs.refresh(id, "status")]);
			expect(controls.reads).toBe(2);
			await h.jobs.close();
			return;
		}
		const entered = Promise.withResolvers<void>();
		const resume = Promise.withResolvers<void>();
		controls.beforeReply = async () => {
			entered.resolve();
			await resume.promise;
		};
		const status = () => h.jobs.refresh(id, "status");
		const recovery = () => h.jobs.recoverPair?.(id);
		const a = first === "status" ? status() : recovery();
		await entered.promise;
		const b = first === "status" ? recovery() : status();
		resume.resolve();
		await Promise.all([a, b]);
		expect(controls.reads).toBe(2);
		expect(controls.wakes).toHaveLength(first === "status" ? 1 : 2);
		await recovery();
		expect(controls.reads).toBe(2);
		controls.time += 15000;
		controls.item = recovered;
		await recovery();
		expect(controls.reads).toBe(first === "status" ? 3 : 2);
		const frame = await h.claim(2);
		const urls: string[] = [];
		await h.jobs.startPair?.(frame, (source) => {
			urls.push(source.url);
		});
		expect(urls).toEqual([
			first === "status" ? recovered.last_frame_url : pairFiles.last_frame_url,
		]);
		await h.jobs.close();
	},
);

test.each(["rank", "token", "generation", "key", "disabled", "expiry", "swept"])(
	"recovery stops at the handoff guard (%s)",
	async (mode) => {
		await using f = await openDelivery();
		const h = await setup(f);
		const { controls, id } = h;
		await h.refresh();
		await h.reopen();
		controls.beforeReply = async () => {
			if (mode === "disabled") controls.enabled = false;
			if (mode === "expiry" || mode === "swept") {
				controls.time = controls.expiry;
				controls.settled = true;
				if (mode === "swept") await h.saves.expirePairStaged(id, controls.time);
			}
			const change =
				mode === "rank"
					? sql`UPDATE gallery_staging SET position=position+100 WHERE media_position=1`
					: mode === "generation"
						? sql`UPDATE gallery_pair_member SET generation=2 WHERE position=1`
						: mode === "token"
							? sql`UPDATE image_job SET read_token='later'`
							: mode === "key"
								? sql`DELETE FROM provider_credential WHERE provider='toapis'`
								: null;
			if (change) await f.db.use((db) => db.run(change));
		};
		await h.jobs.recoverPair?.(id);
		if (mode === "expiry" || mode === "swept") {
			expect(
				await f.db.use((db) =>
					db.get(sql`SELECT read_token,json_extract(billing,'$.status') AS status FROM image_job`),
				),
			).toEqual({ read_token: null, status: "settled" });
			expect(await positions(f)).toMatchObject(
				[1, 2].map((position) => ({ position, rank: null, due: null, tries: 0 })),
			);
		}
		expect(controls.wakes).toEqual([id]);
		expect(controls.reads).toBe(2);
		await h.jobs.close();
	},
);

test.each(["expired at entry", "expired at handoff", "disabled at handoff"])(
	"an unsent recovery cannot use a rolled-back clock (%s)",
	async (mode) => {
		await using f = await openDelivery();
		const h = await setup(f);
		const { controls, id } = h;
		await h.refresh();
		await h.reopen();
		if (mode === "expired at entry") controls.time = controls.expiry;
		else
			controls.afterRead = (row) => {
				if (row && typeof row === "object" && "id" in row && Object.keys(row).length === 1) {
					if (mode === "disabled at handoff") controls.enabled = false;
					else controls.time = controls.expiry;
				}
			};
		await h.jobs.recoverPair?.(id);
		expect(controls.wakes).toEqual([id]);
		expect(controls.reads).toBe(1);
		expect(await f.db.use((db) => db.get(sql`SELECT read_token FROM image_job`))).toEqual({
			read_token: null,
		});
		controls.enabled = true;
		controls.afterRead = () => {};
		controls.time--;
		await h.jobs.recoverPair?.(id);
		expect(controls.reads).toBe(1);
		if (mode === "disabled at handoff") {
			controls.time++;
			await h.jobs.recoverPair?.(id);
			expect(controls.reads).toBe(2);
		}
		await h.jobs.close();
	},
);

test("withdrawal at the tentative query start leaves the recovery read available", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { controls, id } = h;
	await h.refresh();
	await h.reopen();
	const reopenedAt = controls.time;
	const starts = () =>
		f.db.use((db) =>
			db.all(sql`SELECT started FROM provider_start
 WHERE provider='toapis' AND kind='query' AND started>=${reopenedAt}`),
		);
	controls.afterRead = (row) => {
		// The start insert returns a numeric rowid. The reservation returns the job UUID.
		if (row && typeof row === "object" && "id" in row && typeof row.id === "number")
			controls.enabled = false;
	};
	await h.jobs.recoverPair?.(id);
	expect(controls.enabled).toBe(false);
	expect(controls.reads).toBe(1);
	expect(await starts()).toBeEmpty();

	controls.afterRead = () => {};
	controls.enabled = true;
	controls.time++;
	await h.jobs.recoverPair?.(id);
	expect(controls.reads).toBe(2);
	expect(await starts()).toEqual([{ started: controls.time }]);
	await h.jobs.close();
});

test("losing key access during recovery discards the reply without refunding the read", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { controls, id } = h;
	await h.refresh();
	await h.reopen();
	const original = await positions(f);
	const key = join(f.db.directory, providerKeyFilename);
	controls.item = { url: recovered.url };
	controls.beforeReply = async () => chmodSync(key, 0o640);
	try {
		await h.jobs.recoverPair?.(id);
	} finally {
		chmodSync(key, 0o600);
	}
	expect(await positions(f)).toEqual(original);
	expect(controls.wakes).toEqual([id]);
	const row = await f.db.use((db) =>
		db.get<{ next_read_at: number }>(
			sql`SELECT next_read_at FROM image_job WHERE read_token IS NOT NULL`,
		),
	);
	expect(row?.next_read_at).toBeGreaterThan(controls.time);
	controls.beforeReply = async () => {};
	controls.time = (row?.next_read_at ?? 0) + 1;
	await h.jobs.recoverPair?.(id);
	expect(controls.reads).toBe(2);
	await h.jobs.close();
});

test.each(["sweep", "settlement", "resume", "live"])(
	"startup excludes a second read at %s",
	async (mode) => {
		await using f = await openDelivery();
		const h = await setup(f);
		if (mode !== "live") await h.refresh();
		await h.jobs.close();
		await f.reopenInstallation();
		const jobs = h.tracking();
		try {
			h.controls.time += 15000;
			if (mode === "live") await jobs.refresh(h.id, "status");
			expect(h.controls.reads).toBe(1);
			const initial = await positions(f);
			let withdraw = false;
			const recovered = await createGallery(f.db).recover({
				enabled: () => {
					if (!withdraw) return mode !== "sweep";
					withdraw = false;
					return false;
				},
				now: () => {
					// Withdraw exactly once as settlement starts, then re-enable.
					withdraw = mode === "settlement";
					return h.controls.time;
				},
			});
			if (mode === "resume" || mode === "live") expect(recovered?.pairs).toHaveLength(2);
			else expect(recovered?.pairs).toBeUndefined();
			h.controls.enabled = mode !== "resume";
			await jobs.resume(recovered?.pairs);
			h.controls.enabled = true;
			h.controls.time += 15000;
			await jobs.recoverPair?.(h.id);
			expect(h.controls.reads).toBe(1);
			expect(await positions(f)).toEqual(initial);
		} finally {
			await jobs.close();
		}
	},
);

test("restart counts both interrupted writers once and shares a read during backoff", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { controls, id } = h;
	await h.refresh();
	await h.claim(2);
	await h.claim(1);
	expect(await h.reopen()).toBe(2);
	expect(await h.saves.recoverCrashedPairs(controls.time)).toBe(0);
	const after = await positions(f);
	expect(after).toMatchObject(
		[1, 2].map((position) => ({
			position,
			tries: 1,
			due: controls.time + 30000,
			attempt: null,
			bytes: 0,
		})),
	);
	const jobs = h.jobs;
	await jobs.recoverPair?.(id);
	expect(controls.reads).toBe(2);
	expect(await positions(f)).toEqual(after);
	controls.time += 30000;
	const urls: string[] = [];
	for (const position of [2, 1] as const) {
		const claim = await h.claim(position);
		await jobs.startPair?.(claim, (source) => {
			urls.push(source.url);
		});
	}
	expect(urls).toEqual([pairFiles.last_frame_url, pairFiles.url]);
	await jobs.close();
});

test("a deferred frame does not prevent recovering and starting a ready clip", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { controls, id } = h;
	await h.refresh();
	const due = controls.time + 30000;
	const attempt = await h.claim(2);
	attempt.releaseWriter();
	expect(await h.saves.settlePairStaged(attempt, () => controls.time)).toMatchObject({
		kind: "deferred",
	});
	await h.reopen();
	await h.jobs.recoverPair?.(id);
	expect(controls.reads).toBe(2);
	const video = await h.claim(1);
	const urls: string[] = [];
	await h.jobs.startPair?.(video, (source) => {
		urls.push(source.url);
	});
	controls.time = due;
	const frame = await h.claim(2);
	await h.jobs.startPair?.(frame, (source) => {
		urls.push(source.url);
	});
	expect(urls).toEqual([pairFiles.url, pairFiles.last_frame_url]);
	await h.jobs.close();
});

test("a recovered frame expiring at its retry time spends no further try", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { controls, id } = h;
	await h.refresh();
	const shared = controls.expiry;
	await h.claim(2);
	expect(await h.reopen()).toBe(1);
	controls.item = { last_frame_url: recovered.last_frame_url };
	controls.expiry = controls.time + 30000;
	await h.jobs.recoverPair?.(id);
	expect((await positions(f))[1]).toMatchObject({
		outcome: "failed",
		due: null,
		rank: null,
		tries: 1,
	});
	expect(await f.db.use((db) => db.get(sql`SELECT expires_at FROM image_job`))).toEqual({
		expires_at: shared,
	});
	expect(controls.timers.size).toBe(0);
	await h.jobs.close();
});

test("reopening a lone frame due after its retained cutoff spends no recovery read", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { controls, id } = h;
	controls.item = { last_frame_url: recovered.last_frame_url };
	await h.refresh();
	await h.reopen();
	controls.expiry = controls.time + 45000;
	await h.jobs.recoverPair?.(id);
	const writer = await h.claim(2);
	controls.time += 20000;
	writer.releaseWriter();
	expect(await h.saves.settlePairStaged(writer, () => controls.time)).toMatchObject({
		kind: "deferred",
		due: controls.time + 30000,
	});
	await h.reopen();
	expect(controls.time).toBeLessThan(controls.expiry);
	await h.jobs.recoverPair?.(id);
	expect(controls.reads).toBe(2);
	await h.jobs.close();
});

test.each([1, 2] as const)(
	"one restart read restores both Download again sources until position %d reaches its own cutoff",
	async (first) => {
		await using f = await openDelivery();
		const h = await setup(f);
		const { id, controls } = h;
		await h.refresh();
		const cutoff = controls.time + 60000;
		await f.db.use((db) =>
			db.transaction(async (tx) => {
				await tx.run(sql`UPDATE gallery_pair_member SET details=json_object('retryUntil',
					CASE position WHEN ${first} THEN ${cutoff} ELSE ${controls.expiry} END) WHERE job_id=${id}`);
				await stagePairIntent(tx, id, { 1: 4, 2: 4 }, { 1: "download-again", 2: "download-again" });
			}),
		);
		await h.reopen();
		controls.expiry -= 60000;
		const worker = h.jobs.pairWorker;
		if (!worker) throw Error("Missing pair worker");
		await h.jobs.recoverPair?.(id);
		expect(controls.wakes).toEqual([id, id]);
		const pair = (await h.saves.stagedPairs(controls.time, () => controls.time))?.[0];
		if (!pair) throw Error("Missing recovered pair");
		expect(pair.positions).toHaveLength(2);
		for (const slot of pair.positions) {
			expect(slot).toMatchObject({
				generation: 4,
				cause: "download-again",
				end: slot.position === first ? cutoff : controls.expiry,
			});
			expect(worker.ready(pair.job, slot, cutoff - 1)).toBe(true);
			expect(worker.ready(pair.job, { ...slot, cause: "retry" }, cutoff - 1)).toBe(false);
		}
		// Check the deadline without firing the timer first.
		controls.time = cutoff;
		for (const slot of pair.positions)
			expect(worker.ready(pair.job, slot, cutoff)).toBe(slot.position !== first);
		expect([...controls.timers.values()]).toEqual([controls.expiry]);
		await h.jobs.recoverPair?.(id);
		expect(controls.reads).toBe(2);
		await h.jobs.close();
	},
);
