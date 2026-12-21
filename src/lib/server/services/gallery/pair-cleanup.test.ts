import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { sql } from "drizzle-orm";
import { stagingWriters } from "../../db/gallery-staging";
import { setup } from "../jobs/pair-handoff.fixture";
import { capture } from "../queue/contracts/original-delivery";
import { CaptureCleanupFailed } from "./capture";
import { type DeliveryFixture, openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";

const positions = (f: DeliveryFixture) =>
	f.db.use((db) =>
		db.all(
			sql`SELECT m.position,m.attempt,m.due,m.outcome,m.tries,s.attempt AS cleanup,s.bytes,json_extract(m.details,'$.retryUntil') AS cutoff,json_extract(m.details,'$.reason') AS reason FROM gallery_pair_member m LEFT JOIN gallery_staging s ON m.job_id=s.job_id AND s.media_position=m.position ORDER BY m.position`,
		),
	);

async function interrupted(
	h: Awaited<ReturnType<typeof setup>>,
	mode: "disk" | "rollback" | "failed" | "close" | "shutdown" | "withdrawn",
) {
	const writer = await h.claim(2);
	const shutdown = new AbortController();
	let closing: Promise<unknown> | undefined;
	const busy = Object.assign(new Error("busy"), { code: mode === "disk" ? "ENOSPC" : "EBUSY" });
	using _unlink = spyOn(fs, "rm").mockImplementationOnce(async () => {
		if (mode === "close" || mode === "disk" || mode === "rollback") h.controls.time--;
		if (mode === "close") shutdown.abort();
		if (mode === "withdrawn") h.controls.enabled = false;
		if (mode === "shutdown") closing = h.jobs.close();
		throw busy;
	});
	const failure = await h.jobs
		.capturePair?.(
			writer,
			{
				resolve: async () => "93.184.216.34",
				request: async () =>
					new Response(new Uint8Array([0]), { headers: { "content-length": "2" } }),
			},
			shutdown.signal,
		)
		.catch((error: unknown) => error);
	await closing;
	if (mode === "close" || mode === "disk" || mode === "rollback") h.controls.time++;
	if (!(failure instanceof CaptureCleanupFailed)) throw Error("Expected cleanup failure");
	return { writer, failure };
}

test.each(["disk", "failed", "close", "rollback"] as const)(
	"incomplete %s cleanup leaves only the charge and the clip is still eligible",
	async (mode) => {
		await using f = await openDelivery();
		const h = await setup(f);
		await h.refresh();
		const { writer, failure } = await interrupted(h, mode);
		const frame = {
			attempt: null,
			tries: mode === "failed" ? 1 : 0,
			due: mode === "disk" ? null : h.controls.time + (mode === "failed" ? 30000 : 0),
			reason: mode === "disk" ? "disk" : null,
		};
		expect((await positions(f))[1]).toMatchObject({
			...frame,
			cleanup: writer.token,
			bytes: capture.bytes,
		});
		h.controls.time += 30000;
		await expect(h.claim(2)).rejects.toThrow("missing claim");
		const clip = await h.claim(1);
		expect(await h.saves.releasePairStaged(clip)).toBe(true);
		await failure.retry();
		expect((await positions(f))[1]).toMatchObject({
			...frame,
			cleanup: null,
			bytes: mode === "disk" ? null : 0,
		});
		if (mode !== "disk") {
			const retry = await h.claim(2);
			await failure.retry();
			expect(await f.db.use(stagingWriters)).toEqual([
				{ attempt: retry.token, bytes: capture.bytes },
			]);
		}
		await h.jobs.close();
	},
);

test("withdrawal still lets the stopped writer finish cleanup without a try", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	const { failure } = await interrupted(h, "withdrawn");
	await failure.retry();
	expect((await positions(f))[1]).toMatchObject({
		attempt: null,
		cleanup: null,
		due: h.controls.time,
		tries: 0,
		bytes: 0,
	});
	await h.jobs.close();
});

test("expiry retires a deferred retry while its cleanup stays charged until sync", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	const { writer, failure } = await interrupted(h, "failed");
	expect(await h.saves.expirePairStaged(h.id, h.controls.expiry)).toBe(2);
	expect((await positions(f))[1]).toMatchObject({
		attempt: null,
		due: null,
		reason: "expired",
		tries: 1,
		cleanup: writer.token,
		bytes: capture.bytes,
	});
	await failure.retry();
	expect(await f.db.use(stagingWriters)).toBeEmpty();
	await h.jobs.close();
});

test("startup syncs an already unlinked frame before releasing its charge and counting the interrupted clip", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	const video = await h.claim(1, (slot) => slot === 1);
	const { writer } = await interrupted(h, "shutdown");
	await h.jobs.close();
	await f.restart();
	const store = originalStorage(f.db);
	const open = fs.open;
	{
		using _busy = spyOn(fs, "open").mockImplementation(async (path, flags, mode) => {
			if (path === f.db.directory) throw Error("sync busy");
			return open(path, flags, mode);
		});
		await expect(store.recover(() => true)).rejects.toThrow("sync busy");
	}
	expect(await positions(f)).toMatchObject([
		{ attempt: video.token, tries: 0 },
		{ attempt: null, cleanup: writer.token, tries: 0 },
	]);
	expect(await h.reopen()).toBe(1);
	expect(await positions(f)).toMatchObject([
		{ attempt: null, tries: 1, bytes: 0 },
		{ attempt: null, cleanup: null, tries: 0, bytes: 0 },
	]);
	await h.jobs.close();
});

test.each(["restart", "retry"])(
	"late disk failure holds a deferred retry through %s",
	async (mode) => {
		await using f = await openDelivery();
		const h = await setup(f);
		await h.refresh();
		await h.reopen();
		h.controls.expiry -= 60000;
		h.controls.item = { last_frame_url: h.controls.item.last_frame_url };
		await h.jobs.recoverPair?.(h.id);
		const { writer, failure } = await interrupted(h, "failed");
		let next: CaptureCleanupFailed;
		{
			using _busy = spyOn(fs, "rm").mockRejectedValueOnce(
				Object.assign(Error("full"), { code: "ENOSPC" }),
			);
			const error = await failure.retry().catch((cause: unknown) => cause);
			if (!(error instanceof CaptureCleanupFailed) || !error.disk) throw Error("Expected shortage");
			next = error;
		}
		expect((await positions(f))[1]).toMatchObject({
			attempt: null,
			reason: "disk",
			cutoff: h.controls.expiry,
			tries: 1,
			cleanup: writer.token,
			bytes: capture.bytes,
		});
		if (mode === "restart") expect(await h.reopen()).toBe(0);
		else await next.retry();
		expect((await positions(f))[1]).toMatchObject({
			attempt: null,
			reason: "disk",
			cutoff: h.controls.expiry,
			tries: 1,
			bytes: null,
		});
		expect(await h.saves.stagedPairs(h.controls.time, () => h.controls.time)).toBeEmpty();
		await h.jobs.close();
	},
);

test("a rolled-back cleanup marker leaves an actual interruption, counted once", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	await f.db.use((db) =>
		db.run(sql`CREATE TRIGGER reject_cleanup BEFORE UPDATE ON gallery_pair_member
		WHEN OLD.attempt IS NOT NULL AND NEW.attempt IS NULL BEGIN SELECT RAISE(ABORT,'marker failed'); END`),
	);
	await expect(interrupted(h, "close")).rejects.toThrow();
	expect((await positions(f))[1]).toMatchObject({
		attempt: expect.any(String),
		tries: 0,
		bytes: capture.bytes,
	});
	await f.db.use((db) => db.run(sql`DROP TRIGGER reject_cleanup`));
	expect(await h.reopen()).toBe(1);
	expect(await h.reopen()).toBe(0);
	expect((await positions(f))[1]).toMatchObject({ attempt: null, tries: 1, bytes: 0 });
	await h.jobs.close();
});

test("an invalid staging token and a crossed cleanup callback cannot release a charge", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	const { writer, failure } = await interrupted(h, "close");
	expect(await h.saves.reconcilePairCleanup({ ...writer, rank: writer.rank + 1 })).toBe(false);
	await f.db.use((db) =>
		db.run(sql`UPDATE gallery_staging SET attempt='malformed' WHERE media_position=2`),
	);
	await failure.retry();
	await h.reopen();
	expect((await positions(f))[1]).toMatchObject({
		attempt: null,
		cleanup: "malformed",
		bytes: capture.bytes,
	});
	await h.jobs.close();
});
