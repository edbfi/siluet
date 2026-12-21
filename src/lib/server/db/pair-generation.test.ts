import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { openDelivery } from "../services/gallery/original-delivery.fixture";
import { originalStorage } from "../services/gallery/original-storage";
import { captured } from "../services/gallery/pair-verification.fixture";
import { setup } from "../services/jobs/pair-handoff.fixture";
import { pairFiles } from "../services/queue/happywan-pair.fixture";
import { deliveryRevision } from "./delivery-revision";
import { imageStagingLimit } from "./gallery-staging";
import { commitPairCapture } from "./pair-capture";
import { firstPairWork } from "./pair-completion";
import { pairDelivery } from "./pair-delivery";
import { stagePairIntent } from "./pair-intent.fixture";
import { claimedPairWork } from "./pair-staging";

test.each([1, 2] as const)(
	"restart and recover only generation two of position %d",
	async (position) => {
		await using f = await openDelivery();
		const h = await setup(f);
		const { id, controls } = h;
		controls.item =
			position === 1 ? { url: pairFiles.url } : { last_frame_url: pairFiles.last_frame_url };
		await h.refresh();
		await f.db.use((db) =>
			db.transaction(
				(tx) => stagePairIntent(tx, id, { 1: position === 1 ? 2 : 1, 2: position === 2 ? 2 : 1 }),
				{ behavior: "immediate" },
			),
		);
		const queue = async () => {
			const rows = await h.saves.stagedPairs(controls.time, () => controls.time, id);
			if (!rows) throw Error("missing queue");
			return rows;
		};
		const claim = async () => {
			const [{ job }] = await queue();
			const writer = await h.saves.claimPairStaged(
				{ job, position, generation: 2, cause: "retry" },
				{
					clock: () => controls.time,
					limit: imageStagingLimit,
					canSchedule: () => true,
					reserveWriter: () => () => {},
				},
			);
			if (!writer || typeof writer === "string") throw Error("missing writer");
			return writer;
		};
		expect((await queue())[0]?.positions).toMatchObject([{ position, generation: 2 }]);
		await expect(h.claim(position)).rejects.toThrow("missing claim");
		const first = await claim();
		const digest = "b".repeat(64);
		const revision = deliveryRevision(first.job, first.token, position, digest);
		expect(
			await commitPairCapture(
				f.db,
				{
					writer: { ...first, cause: "download-again" },
					current: () => controls.time,
					readable: async () => true,
					expiresAt: controls.expiry,
				},
				{ revision, digest, size: 10, file_identity: "1/2/3" },
				async () => true,
			),
		).toBeFalse();
		const stale = { ...first, generation: 1 };
		expect(
			await f.db.use((db) => db.transaction((tx) => claimedPairWork(tx, stale, controls.time))),
		).toBeUndefined();
		expect(await h.saves.releasePairStaged(stale)).toBe(false);
		expect(await h.saves.settlePairStaged(stale, () => controls.time)).toEqual({ kind: "fenced" });
		first.releaseWriter();
		expect(await h.reopen()).toBe(1);
		controls.expiry -= 60000;
		controls.item = { ...pairFiles };
		await h.jobs.recoverPair?.(id);
		expect(controls.reads).toBe(2);
		controls.time += 30000;
		const writer = await claim();
		expect(writer.tries).toBe(1);
		expect(
			await h.jobs.capturePair?.(writer, {
				resolve: async () => "93.184.216.34",
				request: async (url) => {
					expect(url.pathname).toBe(position === 1 ? "/clip" : "/frame");
					return new Response(
						new Uint8Array(
							position === 1 ? [0, 0, 0, 8, 102, 116, 121, 112] : [255, 216, 0, 1, 255, 217],
						),
					);
				},
			}),
		).toBe("saved");
		const work = await f.db.use((db) => firstPairWork(db, id, controls.time, "settle"));
		expect(work?.members.find((m) => m.position === position)).toMatchObject({
			outcome: "captured",
			cause: "retry",
			cutoff: controls.expiry,
			generation: 2,
		});
		expect(work?.members.find((m) => m.position !== position)).toMatchObject({
			outcome: "missing",
			generation: 1,
			due: null,
		});
		expect(await queue()).toBeEmpty();
		await h.jobs.close();
	},
);

test("a later generation cannot spend its predecessor's startup read", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	h.controls.item = { url: pairFiles.url };
	await h.refresh();
	await h.reopen();
	expect(await h.jobs.pairWorker?.pendingRead(h.id)).toBe(true);
	await f.db.use((db) =>
		db.transaction((tx) => stagePairIntent(tx, h.id, { 1: 2, 2: 1 }), { behavior: "immediate" }),
	);
	await h.jobs.recoverPair?.(h.id);
	expect(h.controls.reads).toBe(1);
	expect(await h.jobs.pairWorker?.pendingRead(h.id)).toBe(false);
	await h.jobs.close();
});

test("a recovery reply cannot shorten the deadline of a newer generation", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { id, controls } = h;
	controls.item = { url: pairFiles.url };
	await h.refresh();
	const stage = (generation: number) =>
		f.db.use((db) => db.transaction((tx) => stagePairIntent(tx, id, { 1: generation, 2: 1 })));
	await stage(2);
	await h.reopen();
	const end = controls.expiry;
	controls.expiry -= 60000;
	controls.beforeReply = async () => {
		await stage(3);
	};
	await h.jobs.recoverPair?.(id);
	expect(controls.reads).toBe(2);
	const current = await f.db.use((db) => firstPairWork(db, id, controls.time, "settle"));
	expect(current?.members.find((m) => m.position === 1)?.generation).toBe(3);
	expect(current?.job.expires_at).toBe(end);
	await h.jobs.close();
});
test("an incomplete generation record pauses delivery and Refresh until recovery", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f);
	await save(1);
	await save(2);
	await finish(1);
	await finish(2);
	const [video] = await originalStorage(f.db).list(h.id);
	const delivery = await pairDelivery(f.db, h.id, 1, video.revision, () => true, "verified");
	if (!delivery) throw Error("Missing verified video");
	expect(await delivery.publish(false, async () => true)).toBeTrue();
	await f.db.use(async (db) => {
		await db.transaction((tx) => stagePairIntent(tx, h.id, { 1: 1, 2: 2 }));
		await db.run(sql`UPDATE image_job SET save_outcome=NULL WHERE id=${h.id}`);
	});
	await h.refresh();
	const chunk = await delivery.publish(false, async () => true);
	const complete = await delivery.publish(true, async () => true);
	await h.jobs.close();
	expect({ chunk, complete, reads: h.controls.reads }).toEqual({
		chunk: null,
		complete: null,
		reads: 1,
	});
});
