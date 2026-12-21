import { expect, test } from "bun:test";
import { openDelivery } from "../services/gallery/original-delivery.fixture";
import { setup } from "../services/jobs/pair-handoff.fixture";
import { pairFiles } from "../services/queue/happywan-pair.fixture";
import { imageStagingLimit } from "./gallery-staging";
import { firstPairWork } from "./pair-completion";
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
				{ job, position, generation: 2 },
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
