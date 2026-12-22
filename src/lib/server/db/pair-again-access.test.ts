import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import {
	type DeliveryFixture,
	now,
	openDelivery,
} from "../services/gallery/original-delivery.fixture";
import { originalStorage } from "../services/gallery/original-storage";
import { clip } from "../services/gallery/pair-verification.fixture";
import { setup } from "../services/jobs/pair-handoff.fixture";
import { idleMs } from "./access-store";
import { addSession, claimOwner, revokeSession } from "./owner-session.fixture";
import { stagePairIntent } from "./pair-intent.fixture";
import { pairRemoval } from "./pair-removal";
import { narrowCompletedRemoval } from "./pair-removal-receipt";
import {
	authorizePairAction,
	authorizePairAgain,
	pairAgainOption,
	pairRetryOptions,
} from "./pair-retry-access";
import { cancelPairRead, reservePairRead } from "./pair-status";

const digest = "session-a";
async function fixture(f: DeliveryFixture, generation = 1) {
	await claimOwner(f.db, "owner", digest, now);
	const h = await setup(f);
	const { id, controls } = h;
	delete controls.item.last_frame_url;
	await h.refresh();
	expect(
		await h.jobs.capturePair?.(await h.claim(1), {
			resolve: async () => "93.184.216.34",
			request: async () => new Response(clip),
		}),
	).toBe("saved");
	await h.jobs.close();
	const at = controls.time + 15000;
	const videoEnd = at + 60000;
	await f.db.use((db) =>
		db.transaction(async (tx) => {
			await tx.run(
				sql`UPDATE gallery_pair_member SET details=${JSON.stringify({ retryUntil: videoEnd })} WHERE position=1`,
			);
			if (generation > 1) {
				await tx.run(
					sql`UPDATE gallery_pair_member SET outcome='failed',details='{"reason":"expired"}' WHERE position=2`,
				);
				await stagePairIntent(tx, id, { 1: 1, 2: generation });
			}
		}),
	);
	const readable = h.jobs.pairWorker?.readable;
	if (!readable) throw Error("Missing pair reader");
	const option = (time = at) =>
		f.db.use((db) => db.transaction((tx) => pairAgainOption(tx, id, digest, time, readable)));
	const storage = originalStorage(f.db);
	const [video] = await storage.list(id);
	await pairRemoval(f.db, () => true).fence(id, 1, video.revision, "remove-both", () => {});
	expect(await option()).toBeUndefined();
	expect(await storage.jointRemoval(() => true).finish(id)).toBe("complete");
	return { id, controls, at, videoEnd, option, readable };
}

test("Download again requires exact confirmation, and stays open until the last eligible position closes", async () => {
	await using f = await openDelivery();
	const { id, controls, at, videoEnd, option, readable } = await fixture(f);
	expect(await option(controls.time - 1)).toEqual({
		positions: [2, 1],
		expiresAt: videoEnd,
		delay: "clock",
		until: controls.time + 5000,
	});
	expect(await option(controls.time)).toMatchObject({ delay: "cooldown" });
	expect(await option(videoEnd)).toEqual({
		positions: [2],
		expiresAt: controls.expiry,
		signature: expect.any(String),
	});
	const action = { id, digest, signature: (await option())?.signature ?? "" };
	await f.db.use((db) =>
		db.transaction(async (tx) => {
			expect(await pairRetryOptions(tx, id, digest, at, readable)).toBeEmpty();
			const check = () => authorizePairAgain(tx, action, videoEnd, readable);
			const grant = await check();
			if (!grant) throw Error("Missing authorization");
			expect(grant.end).toBe(controls.expiry);
			await narrowCompletedRemoval(tx, id, grant.removal.raw, { frameUntil: videoEnd + 1 });
			expect(await check()).toBeUndefined();
			expect(await pairAgainOption(tx, id, digest, videoEnd, readable)).toMatchObject({
				positions: [2],
			});
			expect(await pairAgainOption(tx, id, digest, videoEnd + 1, readable)).toBeUndefined();
			await tx.run(sql`UPDATE image_job SET save_outcome=NULL`);
			expect(await pairAgainOption(tx, id, digest, at, readable)).toBeUndefined();
		}),
	);
});

test("an expired sibling stays closed and a reserved read consumes the signed pair action", async () => {
	await using f = await openDelivery();
	const { id, at, videoEnd, option, readable } = await fixture(f, 3);
	const available = await option();
	expect(available).toEqual({ positions: [1], expiresAt: videoEnd, signature: expect.any(String) });
	expect(await option(videoEnd)).toBeUndefined();
	const action = { id, digest, signature: available?.signature ?? "" };
	await f.db.use((db) =>
		db.transaction(async (tx) => {
			const grant = await authorizePairAgain(tx, action, at, readable);
			if (!grant) throw Error("Missing authorization");
			expect(grant.end).toBe(videoEnd);
			const prior = grant.job;
			const token = crypto.randomUUID();
			const until = videoEnd + 1000;
			await reservePairRead(tx, prior, token, at, until - at, () => true);

			const check = (time: number) =>
				authorizePairAgain(tx, action, time, readable, { prior, token, until });
			expect((await check(at))?.end).toBe(videoEnd);
			await tx.run(sql`SAVEPOINT hold`);
			await tx.run(
				sql`INSERT INTO provider_gate(provider,submit_after,query_after) VALUES('toapis',0,${until}) ON CONFLICT(provider) DO UPDATE SET query_after=${until}`,
			);
			expect(await check(at)).toBeUndefined();
			const settle = (time: number) =>
				authorizePairAgain(tx, action, time, readable, { prior, token, until, settling: true });
			expect((await settle(videoEnd))?.end).toBeGreaterThan(until);
			expect(await settle(until)).toBeUndefined();
			await tx.run(sql`ROLLBACK TO hold`);
			await tx.run(sql`RELEASE hold`);
			await cancelPairRead(tx, prior, token, until);
			expect(await authorizePairAgain(tx, action, at, readable)).toBeUndefined();
		}),
	);
});

test("an exhausted generation prevents Download again even on the expired sibling", async () => {
	await using f = await openDelivery();
	const { option } = await fixture(f, Number.MAX_SAFE_INTEGER);
	expect(await option()).toBeUndefined();
});

test("Download again requires the same session and observation and respects overlapping read limits", async () => {
	await using f = await openDelivery();
	const { id, at, option, readable, videoEnd, controls } = await fixture(f);
	const action = { id, digest, signature: (await option())?.signature ?? "" };
	await addSession(f.db, "other", now);
	await f.db.use((db) =>
		db.transaction(async (tx) => {
			expect(
				await authorizePairAction(tx, { ...action, position: 2 }, at, readable),
			).toBeUndefined();
			expect(
				await authorizePairAction(tx, { ...action, digest: "other" }, at, readable),
			).toBeUndefined();
			const grant = await authorizePairAction(tx, action, at, readable);
			if (!grant) throw Error("Missing authorization");
			const token = crypto.randomUUID();
			const reserved = { prior: grant.job, token, until: videoEnd + 1000 };
			await tx.run(sql`SAVEPOINT cooldown`);
			await tx.run(sql`UPDATE image_job SET next_read_at=${reserved.until}`);
			expect(await pairAgainOption(tx, id, digest, at, readable)).toEqual({
				positions: [2],
				expiresAt: controls.expiry,
				delay: "cooldown",
				until: reserved.until,
			});
			await tx.run(sql`ROLLBACK TO cooldown`);
			await tx.run(sql`RELEASE cooldown`);
			await reservePairRead(tx, grant.job, token, at, reserved.until - at, () => true);
			expect(await pairAgainOption(tx, id, digest, at, readable)).toEqual({
				positions: [2, 1],
				expiresAt: videoEnd,
				delay: "pending",
				until: reserved.until,
			});
			await tx.run(sql`SAVEPOINT providerHold`);
			await tx.run(
				sql`INSERT INTO provider_gate(provider,submit_after,query_after) VALUES('toapis',0,${videoEnd}) ON CONFLICT(provider) DO UPDATE SET query_after=${videoEnd}`,
			);
			expect((await pairAgainOption(tx, id, digest, at, readable))?.positions).toEqual([2]);
			await tx.run(
				sql`UPDATE provider_gate SET query_after=${controls.expiry} WHERE provider='toapis'`,
			);
			expect(await pairAgainOption(tx, id, digest, at, readable)).toBeUndefined();
			await tx.run(sql`ROLLBACK TO providerHold`);
			await tx.run(sql`RELEASE providerHold`);
			for (const change of [
				sql`UPDATE image_job SET video_observation_id=NULL`,
				sql`INSERT INTO gallery_staging(job_id) VALUES(${id})`,
				sql`UPDATE gallery_pair_member SET tries=tries+1 WHERE position=2`,
			]) {
				await tx.run(sql`SAVEPOINT probe`);
				await tx.run(change);
				expect(await authorizePairAction(tx, action, at, readable, reserved)).toBeUndefined();
				await tx.run(sql`ROLLBACK TO probe`);
				await tx.run(sql`RELEASE probe`);
			}
			expect(await authorizePairAction(tx, action, at, readable, reserved)).toBeDefined();
		}),
	);
	await revokeSession(f.db, digest);
	expect(await option()).toBeUndefined();
});

test("the owner session can close Download again before either member expires", async () => {
	await using f = await openDelivery();
	const { id, at, readable } = await fixture(f);
	const digest = "ending";
	await addSession(f.db, digest, at + 1 - idleMs);
	await f.db.use((db) =>
		db.transaction(async (tx) => {
			const offer = await pairAgainOption(tx, id, digest, at, readable);
			if (!offer?.signature) throw Error("Missing signature");
			const action = { id, digest, signature: offer.signature };
			expect((await authorizePairAgain(tx, action, at, readable))?.end).toBe(at + 1);
			expect(await authorizePairAgain(tx, action, at + 1, readable)).toBeUndefined();
		}),
	);
});
