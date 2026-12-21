import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import type { TaskObservation } from "../providers/image-job";
import {
	type DeliveryFixture,
	now,
	openDelivery,
} from "../services/gallery/original-delivery.fixture";
import { originalStorage } from "../services/gallery/original-storage";
import { clip } from "../services/gallery/pair-verification.fixture";
import { statusUpdate } from "../services/jobs/observation";
import { setup } from "../services/jobs/pair-handoff.fixture";
import { completedPair, pairFiles, pairObservation } from "../services/queue/happywan-pair.fixture";
import type { ImageJob } from "./image-job-store";
import { admitPairAgain, pairAgainDecision } from "./pair-again-admission";
import { firstPairWork } from "./pair-completion";
import { stagePairIntent } from "./pair-intent.fixture";
import { pairRemoval } from "./pair-removal";
import { completedRemovalSnapshot } from "./pair-removal-receipt";

const time = now + 30000;
const end = time + 60000;

async function removed(
	f: DeliveryFixture,
	options: {
		generation?: number;
		expired?: boolean;
		frameUntil?: number;
		videoUntil?: number;
	} = {},
) {
	const h = await setup(f);
	const { id } = h;
	delete h.controls.item.last_frame_url;
	h.controls.expiry = end;
	await h.refresh();
	expect(
		await h.jobs.capturePair?.(await h.claim(1), {
			resolve: async () => "93.184.216.34",
			request: async () => new Response(clip),
		}),
	).toBe("saved");
	await h.jobs.close();
	await f.db.use((db) =>
		db.transaction(async (tx) => {
			await tx.run(
				sql`UPDATE image_job SET expires_at=NULL,pause_reason='authorization' WHERE id=${id}`,
			);
			const details = JSON.stringify({
				retryUntil: options.frameUntil ?? end - 1000,
				reason: options.expired ? "expired" : "not-returned",
			});
			await tx.run(
				sql`UPDATE gallery_pair_member SET tries=3,outcome=${options.expired ? "failed" : "missing"},details=${details} WHERE job_id=${id} AND position=2`,
			);
			if (options.videoUntil !== undefined)
				await tx.run(
					sql`UPDATE gallery_pair_member SET details=${JSON.stringify({ retryUntil: options.videoUntil })} WHERE job_id=${id} AND position=1`,
				);
			if (options.generation) await stagePairIntent(tx, id, { 1: options.generation, 2: 2 });
		}),
	);
	const storage = originalStorage(f.db);
	const [video] = await storage.list(id);
	await pairRemoval(f.db, () => true).fence(id, 1, video.revision, "remove-both", () => {});
	expect(await storage.jointRemoval(() => true).finish(id)).toBe("complete");
	const snapshot = () => f.db.use((db) => completedRemovalSnapshot(db, id));
	const check = (reply: TaskObservation) =>
		f.db.use((db) =>
			db.transaction(
				async (tx) => {
					const before = await completedRemovalSnapshot(tx, id);
					if (!before) throw Error("Missing proof");
					const { update } = statusUpdate(before.job, reply, time, 5000);
					const decision = pairAgainDecision(before.job, reply, update);
					const row = await tx.get<ImageJob>(
						sql`UPDATE image_job SET pause_reason=${decision.note},billing=${update.billing && JSON.stringify(update.billing)} WHERE id=${id} RETURNING *`,
					);
					if (!row) throw Error("Missing status");
					const result = await admitPairAgain(tx, before, row, decision, time);
					const work = await firstPairWork(tx, id, time, "settle");
					expect(work?.job ?? (await completedRemovalSnapshot(tx, id))?.job).toEqual(row);
					return { row, members: work?.members, ...result };
				},
				{ behavior: "immediate" },
			),
		);
	return { snapshot, check };
}

async function tail(f: DeliveryFixture, rank: number) {
	const other = await completedPair(f.db);
	await f.db.use((db) =>
		db.run(sql`INSERT INTO gallery_staging(position,job_id) VALUES(${rank},${other.id})`),
	);
}

test("a first JPEG and the video enter one generation above both histories, frame first", async () => {
	await using f = await openDelivery();
	const { check, snapshot } = await removed(f, { generation: 4 });
	await tail(f, 80);
	const { armed, row, recheckAt, members } = await check(
		await pairObservation(pairFiles, now + 31 * 86400000),
	);
	expect(row).toMatchObject({ save_hold: null, pause_reason: null, expires_at: null });
	expect(JSON.parse(row.save_outcome ?? "{}").pairIntent).toBe(1);
	expect(await snapshot()).toBeUndefined();
	expect(recheckAt).toBe(end - 1000);
	expect(armed).toEqual([
		{
			position: 2,
			due: time,
			cutoff: end - 1000,
			retry: { rank: 81, tries: 0, generation: 5, cause: "download-again" },
		},
		{
			position: 1,
			due: time,
			cutoff: end,
			retry: { rank: 82, tries: 0, generation: 5, cause: "download-again" },
		},
	]);
	expect(members?.map((m) => [m.outcome, m.bytes, m.tries])).toEqual([
		["pending", 0, 0],
		["pending", 0, 0],
	]);
});

test.each([true, false])(
	"recorded or newly elapsed expiry takes priority over an invalid frame (recorded %j)",
	async (expired) => {
		await using f = await openDelivery();
		const { check } = await removed(f, { expired, frameUntil: expired ? end : time });
		const { armed, members, recheckAt, row } = await check(
			await pairObservation({ url: pairFiles.url, last_frame_url: "bad" }, end - 2000),
		);
		expect(armed.map((m) => m.position)).toEqual([1]);
		expect(row.expires_at).toBe(end - 2000);
		expect(recheckAt).toBe(end - 2000);
		expect(members?.[0]).toMatchObject({
			cutoff: 0,
			tries: 3,
			generation: 1,
			cause: "completion",
			outcome: "failed",
			hold: "failed",
			details: '{"retryUntil":0,"reason":"expired"}',
		});
	},
);

test("a first frame advances past the expired video's generation without restoring it", async () => {
	await using f = await openDelivery();
	const { check } = await removed(f, { generation: 4, videoUntil: time });
	const { members, armed, recheckAt, row } = await check(await pairObservation(pairFiles));
	expect(JSON.parse(row.save_outcome ?? "{}")).toMatchObject({ pairIntent: 2, withheld: 1 });
	expect(armed).toMatchObject([{ position: 2, retry: { generation: 5, cause: "download-again" } }]);
	expect(recheckAt).toBe(end - 1000);
	expect(members?.[1]).toMatchObject({
		generation: 4,
		cause: "retry",
		cutoff: 0,
		outcome: "failed",
		hold: "failed",
		rank: null,
		details: '{"retryUntil":0,"reason":"expired"}',
	});
});

test("a missing unarmed frame still determines the first recheck", async () => {
	await using f = await openDelivery();
	const { check } = await removed(f, { generation: 3 });
	const { members, recheckAt, row } = await check(await pairObservation({ url: pairFiles.url }));
	expect(JSON.parse(row.save_outcome ?? "{}")).toMatchObject({ pairIntent: 2, withheld: 2 });
	expect(recheckAt).toBe(end - 1000);
	expect(members?.[0]).toMatchObject({
		generation: 2,
		cause: "retry",
		tries: 3,
		cutoff: end - 1000,
		outcome: "missing",
		rank: null,
	});
});

test.each([
	["unsupported", "unsupported", "container", { ...pairFiles, format: "webm" }],
	["missing", "failed", "not-returned", { last_frame_url: pairFiles.last_frame_url }],
	["failed", "failed", "invalid-link", { ...pairFiles, url: "bad" }],
] as const)(
	"a first frame starts when the clip is %s without shortening the shared end",
	async (outcome, hold, reason, item) => {
		await using f = await openDelivery();
		const { check } = await removed(f);
		const limit = end - 3000;
		const { armed, row, members } = await check(await pairObservation(item, limit));
		expect(armed.map((m) => m.position)).toEqual([2]);
		expect(row.expires_at).toBeNull();
		expect(members?.[0].cutoff).toBe(limit);
		expect(members?.[1]).toMatchObject({
			outcome,
			hold,
			cutoff: limit,
			rank: null,
			details: JSON.stringify({ retryUntil: limit, reason }),
		});
	},
);

test("only an authenticated completion can clear a pause or narrow the v1 confirmation", async () => {
	await using f = await openDelivery();
	const { snapshot, check } = await removed(f);
	const prior = await snapshot();
	if (!prior) throw Error("Missing proof");
	const crossed = await check(await pairObservation(pairFiles, time, "other"));
	expect(crossed.armed).toEqual([]);
	expect(crossed.row).toMatchObject({ save_outcome: prior.raw, pause_reason: "authorization" });
	expect(crossed.recheckAt).toBe(end - 1000);
	const invalid = await check(await pairObservation(pairFiles, NaN));
	expect(invalid.armed).toEqual([]);
	expect(invalid.row).toMatchObject({ save_outcome: prior.raw, pause_reason: null });
	const limit = end - 5000;
	const failed = await check(await pairObservation({ url: "bad" }, limit));
	expect(failed.armed).toEqual([]);
	expect(failed.recheckAt).toBe(limit);
	expect(failed.row).toMatchObject({ save_hold: "removed", expires_at: null });
	expect(failed.row.save_outcome).not.toBe(prior.raw);
	expect(JSON.parse(failed.row.save_outcome ?? "{}").pairRemoved).toBe(1);
	expect((await snapshot())?.members).toMatchObject([
		{ tries: 3, outcome: "missing", retryUntil: limit },
		{ outcome: "captured", tries: 0, retryUntil: limit },
	]);
	const later = await check(await pairObservation(pairFiles, end));
	expect(later.armed.map((m) => m.cutoff)).toEqual([limit, limit]);
});

test("a fresh shared expiry closes both positions without lifting the hold", async () => {
	await using f = await openDelivery();
	const { check, snapshot } = await removed(f);
	const { armed, row, recheckAt } = await check(await pairObservation(pairFiles, time));
	expect(armed).toEqual([]);
	expect(row).toMatchObject({ save_hold: "removed", expires_at: time, pause_reason: null });
	expect(recheckAt).toBeUndefined();
	expect((await snapshot())?.members.map((m) => m.retryUntil)).toEqual([0, 0]);
});

test("a billing dispute preserves v2 history and zeroes an already expired frame", async () => {
	await using f = await openDelivery();
	const { check, snapshot } = await removed(f, { generation: 4, expired: true });
	const reply = await pairObservation(pairFiles, end - 5000);
	if (reply.kind !== "observed") throw Error("Expected completion");
	reply.billing = { status: "conflicting" };
	const before = await snapshot();
	const { armed, row, recheckAt } = await check(reply);
	expect(armed).toEqual([]);
	expect(recheckAt).toBe(end - 5000);
	expect(row).toMatchObject({
		save_hold: "removed",
		expires_at: end - 5000,
		pause_reason: null,
	});
	expect(JSON.parse(row.billing ?? "{}").status).toBe("conflicting");
	expect(row.save_outcome).not.toBe(before?.raw);
	expect(JSON.parse(row.save_outcome ?? "{}").pairRemoved).toBe(2);
	expect((await snapshot())?.members).toMatchObject([
		{ generation: 2, tries: 3, retryUntil: 0, reason: "expired" },
		{ generation: 4, retryUntil: end - 5000 },
	]);
});

test("one free rank cannot grant two transfers or lose the new billing and limits", async () => {
	await using f = await openDelivery();
	const { check, snapshot } = await removed(f);
	await tail(f, Number.MAX_SAFE_INTEGER - 1);
	const reply = await pairObservation(pairFiles, end - 2000);
	if (reply.kind !== "observed") throw Error("Expected completion");
	reply.billing = { status: "settled", credits: "5", usd: null };
	const { armed, row } = await check(reply);
	expect(armed).toEqual([]);
	expect(row).toMatchObject({ save_hold: "removed", pause_reason: null, expires_at: end - 2000 });
	expect(JSON.parse(row.billing ?? "{}")).toEqual(reply.billing);
	expect((await snapshot())?.members.map((m) => m.retryUntil)).toEqual([end - 2000, end - 2000]);
	const single = await check(await pairObservation({ url: pairFiles.url }));
	expect(single.armed).toMatchObject([{ position: 1, retry: { rank: Number.MAX_SAFE_INTEGER } }]);
});

test.each(["generation", "changed sibling"])(
	"%s failure rolls back the whole admission",
	async (failure) => {
		await using f = await openDelivery();
		const { check, snapshot } = await removed(f, {
			generation: failure === "generation" ? Number.MAX_SAFE_INTEGER : 3,
		});
		if (failure === "changed sibling")
			await f.db.use((db) =>
				db.run(
					sql`CREATE TRIGGER edit AFTER UPDATE OF save_hold ON image_job BEGIN UPDATE gallery_pair_member SET tries=2 WHERE job_id=NEW.id AND position=2; END`,
				),
			);
		const before = await snapshot();
		await expect(check(await pairObservation(pairFiles, end - 2000))).rejects.toThrow(
			failure === "generation" ? "no longer authorized" : "changed before commit",
		);
		expect(await snapshot()).toEqual(before);
		expect(
			await f.db.use((db) => db.all(sql`SELECT 1 FROM gallery_staging WHERE media_position>0`)),
		).toEqual([]);
	},
);
