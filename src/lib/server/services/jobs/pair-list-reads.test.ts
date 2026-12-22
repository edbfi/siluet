import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { sql } from "drizzle-orm";
import type { HistoryFilter } from "../../../shared/jobs/history";
import { deliveryRevision } from "../../db/delivery-revision";
import { imageJobStore } from "../../db/image-job-store";
import { recordQueryHold } from "../../db/provider-gate";
import { providerStore } from "../../db/provider-store";
import * as signatures from "../../db/review-signature";
import { type DeliveryFixture, now, openDelivery } from "../gallery/original-delivery.fixture";
import { originalStorage } from "../gallery/original-storage";
import { captured, frame, offlineGallery } from "../gallery/pair-verification.fixture";
import * as claims from "../queue/contracts/happywan-pair-claim";
import { capture } from "../queue/contracts/original-delivery";
import { pairFileProbe } from "./pair-facts";
import { setup } from "./pair-handoff.fixture";
import { pairActivityReader as activity, filters, type Jobs, write } from "./pair-lists.fixture";
import { pendingPair } from "./pair-timer.fixture";
import { createJobTracking } from "./tracking";

const total = async (jobs: Jobs, filter: HistoryFilter) => (await jobs.overview({ filter })).total;
async function shown(jobs: Jobs) {
	const found: string[] = [];
	for (const filter of filters) if (await total(jobs, filter)) found.push(filter);
	const { counts } = (await jobs.overview()).items[0];
	return { count: Object.entries(counts).find(([, n]) => n)?.[0], filters: found };
}
function viewer(
	f: DeliveryFixture,
	time: () => number,
	enabled = () => true,
	beforeKey: () => Promise<unknown> = async () => {},
) {
	const store = providerStore(f.db);
	return createJobTracking(
		f.db,
		{
			...store,
			credential: async (...args) => {
				if ((await beforeKey()) === null) return null;
				return store.credential(...args);
			},
		},
		{
			now: time,
			offlinePair: {
				enabled,
				respond: () => {
					throw Error("unexpected send");
				},
				status: async () => {
					throw Error("unexpected read");
				},
				statusTimer: () => () => {},
			},
		},
	);
}
/** Make the chosen reads of each file fail, counting from one. */
function failReads(code: "EBUSY" | "ENOENT", files: { path: string }[], ...fail: number[]) {
	const lstat = fs.lstat;
	const reads = new Map(files.map(({ path }) => [path, 0]));
	return spyOn(fs, "lstat").mockImplementation((async (path, options) => {
		const count = (reads.get(String(path)) ?? Number.NaN) + 1;
		if (count) reads.set(String(path), count);
		if (fail.includes(count)) throw Object.assign(Error("unavailable"), { code });
		return lstat(path, options);
	}) as typeof fs.lstat);
}
/** A pair with both files verified, and the page and lists that show it. */
async function savedPair(f: DeliveryFixture) {
	const { h, save, finish } = await captured(f);
	await save(1);
	await save(2);
	await finish(1);
	await finish(2);
	const gallery = offlineGallery(f, h);
	const page = async () =>
		(await gallery.pairDetail?.(h.id, new AbortController().signal))?.jobs.map((m) => m.status);
	return { h, page, files: await originalStorage(f.db).list(h.id) };
}

test("a file lost from disk leaves Saved at once", async () => {
	await using f = await openDelivery();
	const { h, page, files } = await savedPair(f);
	const jobs = viewer(f, () => h.controls.time);
	const saved = { count: "saved", filters: ["saved"] };
	expect(await shown(jobs)).toEqual(saved);
	const [, frame] = files;
	await fs.rename(frame.path, `${frame.path}.kept`);
	expect(await page()).toEqual(["verified", "changed"]);
	// The filter that did not list the pair must notice without reading another one first.
	expect(await total(jobs, "attention")).toBe(1);
	expect(await shown(jobs)).toEqual({ count: "partly saved", filters: ["attention", "saved"] });
	await fs.rename(files[0].path, `${files[0].path}.kept`);
	expect(await total(jobs, "saved")).toBe(0);
	expect(await shown(jobs)).toEqual({ count: "failed", filters: ["attention"] });
	const lstat = fs.lstat;
	{
		using _busy = spyOn(fs, "lstat").mockImplementation((async (path, options) => {
			if (path === frame.path) throw Object.assign(Error("busy"), { code: "EBUSY" });
			return lstat(path, options);
		}) as typeof fs.lstat);
		expect(await page()).toEqual(["changed", "unchecked"]);
		expect(await shown(jobs)).toEqual({ count: "failed", filters: ["attention"] });
	}
	await jobs.close();
	await h.jobs.close();
});

test("a queued file counts as saving only while a download may start", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	const { controls } = h;
	const jobs = viewer(f, () => controls.time);
	const saving = { count: "saving", filters: ["active"] };
	const paused = { count: "paused", filters: ["attention"] };
	const read = async () => {
		const lists = await shown(jobs);
		const { items } = await activity(f, jobs, () => controls.time).read();
		expect(items).toHaveLength(lists.count === "saving" ? 1 : 0);
		return lists;
	};
	expect(await read()).toEqual(saving);
	const listing = (set: ReturnType<typeof sql>) =>
		write(f, sql`UPDATE provider_inventory SET ${set}`);
	await listing(sql`checked_at=${controls.time - 86_400_000}`);
	expect(await read()).toEqual(paused);
	await listing(sql`checked_at=${now},models='["other"]'`);
	expect(await read()).toEqual(paused);
	await listing(sql`models='["happywan"]'`);
	expect(await read()).toEqual(saving);
	await listing(sql`checked_at=${controls.time - 86_400_000 + 500}`);
	expect(await read()).toEqual(saving);
	controls.time += 500;
	// Read the filter that did not list the pair first. Listing it would recheck it.
	expect(await total(jobs, "attention")).toBe(1);
	expect(await read()).toEqual(paused);
	await listing(sql`checked_at=${now}`);
	const cutoff = controls.time + 1000;
	for (const position of [2, 1]) {
		await write(
			f,
			sql`UPDATE gallery_pair_member SET details=${JSON.stringify({ retryUntil: cutoff })} WHERE position=${position}`,
		);
		controls.time = cutoff - 1;
		expect(await read()).toEqual(saving);
		controls.time = cutoff;
		expect(await read()).toEqual(
			position === 2 ? saving : { count: "failed", filters: ["attention"] },
		);
	}
	await jobs.close();
	await h.jobs.close();
});

test("one response never lists and counts a pair under different facts", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { c } = h;
	let lookups = 0;
	// The key becomes unreadable after the filter has looked at it.
	c.credential = async () => {
		if (++lookups > 1) throw Error("unavailable");
	};
	const { items } = await h.jobs.overview({ filter: "active" });
	expect(items.map(({ counts }) => counts.tracking)).toEqual([1]);
});

test("filters forget pair facts when pair work is withdrawn, restored or closed", async () => {
	await using f = await openDelivery();
	const { h } = await savedPair(f);
	let enabled = true;
	const jobs = viewer(
		f,
		() => h.controls.time,
		() => enabled,
	);
	expect(await total(jobs, "saved")).toBe(1);
	for (enabled of [false, true, false, true])
		expect(await total(jobs, "saved")).toBe(enabled ? 1 : 0);
	await jobs.close();
	expect(await total(jobs, "saved")).toBe(0);
	await h.jobs.close();
});

test("pair work withdrawn during a read contributes nothing to it", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { c } = h;
	const withdraw = async () => {
		c.enabled = true;
		c.credential = async () => {
			c.enabled = false;
		};
	};
	await withdraw();
	expect(await total(h.jobs, "active")).toBe(0);
	await withdraw();
	expect((await h.jobs.overview()).items[0].counts).toMatchObject({ tracking: 0, paused: 1 });
	await withdraw();
	expect((await activity(f, h.jobs, () => c.time).read()).items).toEqual([]);
});

test("a queued file withdrawn during a read contributes nothing to it", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	let enabled = true;
	const time = () => h.controls.time;
	const jobs = viewer(
		f,
		time,
		() => enabled,
		async () => {
			enabled = false;
		},
	);
	expect((await activity(f, jobs, time).read()).items).toEqual([]);
	enabled = true;
	expect(await total(jobs, "active")).toBe(0);
	await jobs.close();
	await h.jobs.close();
});

test("Activity never shows a pair paused before its rows are read", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const reader = activity(f, h.jobs, () => h.c.time);
	const { use } = f.db;
	let uses = 0;
	let pauseAfter = 0;
	f.db.use = async (work) => {
		const result = await use(work);
		if (++uses === pauseAfter)
			await use((db) => db.run(sql`UPDATE image_job SET pause_reason='authorization'`));
		return result;
	};
	try {
		expect((await reader.read()).items).toHaveLength(1);
		const reads = uses;
		for (pauseAfter = 1; pauseAfter < reads; pauseAfter++) {
			await use((db) => db.run(sql`UPDATE image_job SET pause_reason=NULL`));
			uses = 0;
			expect((await reader.read()).items, `paused after use ${pauseAfter}`).toEqual([]);
		}
	} finally {
		f.db.use = use;
	}
});

test("an ordinary Save claim on a saved pair removes it from Saved until the claim clears", async () => {
	await using f = await openDelivery();
	const { h } = await savedPair(f);
	const jobs = viewer(f, () => h.controls.time);
	expect(await shown(jobs)).toEqual({ count: "saved", filters: ["saved"] });
	await write(f, sql`INSERT INTO gallery_staging(job_id) VALUES (${h.id})`);
	// Reading another filter must already clear the cached match, whatever page it is on.
	await total(jobs, "active");
	expect(await f.db.use((db) => db.get(sql`SELECT saved FROM draft_overview`))).toEqual({
		saved: 0,
	});
	expect(await shown(jobs)).toEqual({ count: "completed", filters: [] });
	await write(f, sql`DELETE FROM gallery_staging WHERE job_id=${h.id} AND media_position=0`);
	expect(await total(jobs, "saved")).toBe(1);
	await jobs.close();
	await h.jobs.close();
});

test("a paused completed pair still points to its page", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	await write(f, sql`UPDATE image_job SET pause_reason='authorization'`);
	const jobs = viewer(f, () => h.controls.time);
	const [{ anchor }] = (await jobs.overview()).items as { anchor: { message: string } }[];
	expect(anchor.message).toMatch(/denied access.*Open the job for file and status details\.$/);
	await jobs.close();
	await h.jobs.close();
});

test("polling authenticates only pairs that can still change", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f, 5);
	const { c, ids } = h;
	const [, ended, paused, hidden, failed] = ids;
	await write(f, sql`UPDATE image_job SET expires_at=${now} WHERE id=${ended}`);
	await write(f, sql`UPDATE image_job SET pause_reason='authorization' WHERE id=${paused}`);
	await write(f, sql`UPDATE image_job SET contract=replace(contract,'"','" ') WHERE id=${hidden}`);
	await write(f, sql`UPDATE image_job SET state='failed' WHERE id=${failed}`);
	await h.restart();
	const reader = activity(f, h.jobs, () => c.time);
	using checked = spyOn(claims, "validPairClaim");
	const seen = () => new Set(checked.mock.calls.map(([job]) => job.id));
	expect((await reader.read()).items).toHaveLength(1);
	// A recent ending is authenticated until it leaves Activity's window.
	expect(seen()).toEqual(new Set([ids[0], failed]));
	expect(await total(h.jobs, "active")).toBe(1);
	checked.mockClear();
	expect(await total(h.jobs, "active")).toBe(1);
	expect(seen()).toEqual(new Set([ids[0]]));
	const due = await f.db.use((db) =>
		db.all(sql`SELECT id FROM draft_overview WHERE refresh<=${c.time}`),
	);
	expect(due).toEqual([{ id: ids[0] }]);
});

test("a held damaged file is not authenticated on every Activity poll", async () => {
	await using f = await openDelivery();
	const { h } = await savedPair(f);
	await write(
		f,
		sql`UPDATE gallery_pair_member SET revision=NULL,width=NULL,height=NULL,saved_at=NULL,outcome='damaged',hold='failed',tries=1 WHERE position=2`,
	);
	await write(
		f,
		sql`UPDATE gallery_original SET classification='damaged',reason='decode' WHERE position=2`,
	);
	const jobs = viewer(f, () => h.controls.time);
	expect(await shown(jobs)).toEqual({ count: "partly saved", filters: ["attention", "saved"] });
	using checked = spyOn(claims, "validPairClaim");
	expect((await activity(f, jobs, () => h.controls.time).read()).items).toEqual([]);
	expect(checked).not.toHaveBeenCalled();
	await jobs.close();
	await h.jobs.close();
});

test("one read looks up the key and the signer once for all of its pairs", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f, 4);
	const { c } = h;
	let keys = 0;
	c.credential = async () => {
		keys++;
	};
	using signers = spyOn(signatures, "availableReviewSignerIn");
	const once = async (read: () => Promise<unknown>) => {
		keys = 0;
		signers.mockClear();
		await read();
		return [keys, signers.mock.calls.length];
	};
	expect(await once(() => h.jobs.overview({ filter: "active" }))).toEqual([1, 1]);
	expect(await once(() => h.jobs.overview())).toEqual([1, 1]);
	expect(await once(() => activity(f, h.jobs, () => c.time).read())).toEqual([1, 1]);
});

test("a resting pair that loses its timer asks for attention within a minute", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { c } = h;
	await f.db.use((db) => recordQueryHold(db, "toapis", now + 600000));
	expect(await total(h.jobs, "attention")).toBe(0);
	const [wake] = h.timers.keys();
	c.time--;
	await wake?.();
	expect(h.timers.size).toBe(0);
	c.time += 60_000;
	expect(await total(h.jobs, "attention")).toBe(0);
	c.time += 1;
	expect(await total(h.jobs, "attention")).toBe(1);
});

test.each([
	["fails", async () => Promise.reject(Error("busy"))],
	["finds nothing", async () => null],
])("a key read that %s once does not stay in a cached filter", async (_, miss) => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	const { controls } = h;
	let fail = true;
	const jobs = viewer(
		f,
		() => controls.time,
		undefined,
		async () => {
			if (fail) return miss();
		},
	);
	expect(await total(jobs, "attention")).toBe(1);
	fail = false;
	controls.time += 60_000;
	expect(await total(jobs, "active")).toBe(1);
	await jobs.close();
	await h.jobs.close();
});

test("a check whose key could not be read once returns to Active", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { c } = h;
	const store = providerStore(f.db);
	const { credential } = c;
	c.credential = async () => null;
	expect(await total(h.jobs, "attention")).toBe(1);
	c.credential = credential;
	c.time += 60_000;
	expect(await total(h.jobs, "active")).toBe(1);
	// A replaced key cannot come back, so only a write brings the pair up again.
	await store.save("toapis", "offline-credential", c.time, false, 1);
	expect(await total(h.jobs, "attention")).toBe(1);
	const due = await f.db.use((db) =>
		db.all(sql`SELECT id FROM draft_overview WHERE refresh<=${c.time + 60_000}`),
	);
	expect(due).toEqual([]);
});

test.each(["EBUSY", "ENOENT"] as const)(
	"a passing %s disk error neither splits a response nor stays in a cached filter",
	async (code) => {
		await using f = await openDelivery();
		const { h, files } = await savedPair(f);
		const jobs = viewer(f, () => h.controls.time);
		const read = async (filter: HistoryFilter) =>
			(await jobs.overview({ filter })).items.map(({ counts }) => [counts.saved, counts.failed]);
		{
			// The probe sees both files. Only the authenticated check after it fails.
			using _busy = failReads(code, files, 2);
			expect(await read("attention")).toEqual([[0, 1]]);
		}
		h.controls.time += 60_000;
		expect(await read("attention")).toEqual([]);
		expect(await read("saved")).toEqual([[1, 0]]);
		{
			// The cached match is wrong by the time its page is counted.
			using _busy = failReads(code, files, 2);
			expect(await read("saved")).toEqual([]);
		}
		h.controls.time += 60_000;
		expect(await read("saved")).toEqual([[1, 0]]);
		{
			using _busy = failReads(code, files, 1, 2);
			expect(await read("active")).toEqual([]);
		}
		// The probe itself saw this error, so it also notices the end of it.
		expect(await read("saved")).toEqual([[1, 0]]);
		await jobs.close();
		await h.jobs.close();
	},
);

test.each(["downloading", "waiting"])(
	"a passing disk error keeps a stored file in Saved while the other is %s",
	async (other) => {
		await using f = await openDelivery();
		const { h, save, finish } = await captured(f);
		await save(1);
		await finish(1);
		if (other === "waiting") {
			await write(
				f,
				sql`UPDATE gallery_pair_member SET attempt=NULL,claimed_at=NULL WHERE position=2`,
			);
			await write(f, sql`UPDATE gallery_staging SET attempt=NULL,bytes=0 WHERE media_position=2`);
		}
		const jobs = viewer(f, () => h.controls.time);
		const saving = { count: "saving", filters: ["active", "saved"] };
		expect(await shown(jobs)).toEqual(saving);
		{
			using _busy = failReads("EBUSY", await originalStorage(f.db).list(h.id), 2);
			expect(await total(jobs, "saved")).toBe(0);
		}
		h.controls.time += 60_000;
		expect(await total(jobs, "saved")).toBe(1);
		await jobs.close();
		await h.jobs.close();
	},
);

test.each(["waiting", "downloading", "downloaded"])(
	"a %s replacement counts as saving until it can no longer finish",
	async (step) => {
		await using f = await openDelivery();
		const { h, save, finish } = await captured(f, undefined, frame.subarray(0, -2));
		for (const position of [2, 1] as const) {
			await save(position);
			await finish(position);
		}
		const { id, controls } = h;
		const [, prior] = await originalStorage(f.db).list(id);
		// The second try starts after its backoff.
		controls.time += 30_000;
		const token = crypto.randomUUID();
		const details = JSON.stringify({
			retryUntil: controls.expiry,
			previousRevision: prior.revision,
		});
		await write(
			f,
			sql`UPDATE gallery_pair_member SET tries=1,hold=NULL,due=${controls.time},attempt=${token},claimed_at=${controls.time},details=${details} WHERE position=2`,
		);
		await write(
			f,
			sql`INSERT INTO gallery_staging(job_id,media_position,attempt,bytes) VALUES(${id},2,${token},${capture.bytes})`,
		);
		if (step === "waiting") {
			await write(
				f,
				sql`UPDATE gallery_pair_member SET attempt=NULL,claimed_at=NULL WHERE position=2`,
			);
			await write(f, sql`UPDATE gallery_staging SET attempt=NULL,bytes=0 WHERE media_position=2`);
		}
		if (step === "downloaded") {
			const digest = "a".repeat(64);
			const job = await imageJobStore(f.db).get(id);
			if (!job) throw Error("Missing job");
			await write(
				f,
				sql`INSERT INTO gallery_original SELECT job_id,position,${deliveryRevision(job, token, 2, digest)},${token},kind,size,file_identity,${digest},'pending',NULL,1,1,NULL,NULL,0 FROM gallery_original WHERE revision=${prior.revision}`,
			);
			await write(
				f,
				sql`UPDATE gallery_pair_member SET due=NULL,attempt=NULL,claimed_at=NULL WHERE position=2`,
			);
		}
		const jobs = viewer(f, () => controls.time);
		const saving = { count: "saving", filters: ["active", "saved"] };
		expect(await shown(jobs)).toEqual(saving);
		await fs.rename(prior.path, `${prior.path}.kept`);
		// Save never starts a replacement whose damaged file is gone.
		const lost = { count: "partly saved", filters: ["attention", "saved"] };
		expect(await shown(jobs)).toEqual(step === "waiting" ? lost : saving);
		await jobs.close();
		await h.jobs.close();
	},
);

test("a pair whose checks ended asks for attention once its model list goes stale", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { c } = h;
	await write(f, sql`UPDATE image_job SET expires_at=${now}`);
	await write(f, sql`UPDATE provider_inventory SET checked_at=${now - 86_400_000 + 500}`);
	expect(await shown(h.jobs)).toEqual({ count: "manual", filters: [] });
	c.time = now + 500;
	expect(await total(h.jobs, "attention")).toBe(1);
});

test("Activity does not authenticate files that wait for another key or model list", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	const { controls } = h;
	const jobs = viewer(f, () => controls.time);
	const reader = activity(f, jobs, () => controls.time);
	expect((await reader.read()).items).toHaveLength(1);
	using checked = spyOn(claims, "validPairClaim");
	const listing = (at: number) => write(f, sql`UPDATE provider_inventory SET checked_at=${at}`);
	await listing(controls.time - 86_400_000);
	expect((await reader.read()).items).toEqual([]);
	await listing(now);
	// The same key entered again is a new revision, so it cannot finish these downloads.
	await providerStore(f.db).save("toapis", "offline-credential", controls.time, false, 1);
	expect((await reader.read()).items).toEqual([]);
	expect(checked).not.toHaveBeenCalled();
	expect(await shown(jobs)).toEqual({ count: "paused", filters: ["attention"] });
	await jobs.close();
	await h.jobs.close();
});

test("the disk check covers every file in turn", async () => {
	await using f = await openDelivery();
	const { h, files } = await savedPair(f);
	const probe = pairFileProbe(f.db, 1);
	const next = () => f.db.use((db) => probe(db));
	for (const { path } of files) await fs.rename(path, `${path}.kept`);
	const moved = [await next(), await next(), await next(), await next()];
	expect(moved.flat()).toEqual([h.id, h.id]);
	await h.jobs.close();
});
