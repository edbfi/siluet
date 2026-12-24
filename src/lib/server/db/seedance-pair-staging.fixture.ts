import { expect } from "bun:test";
import type { DeliveryFixture } from "../services/gallery/original-delivery.fixture";
import { setup } from "../services/jobs/seedance-pair-lookup.fixture";
import { models } from "../services/queue/seedance-pair.fixture";
import { imageStagingLimit } from "./gallery-staging";
import type { PairSlot, PairWriter } from "./pair-staging";
import { seedancePairWriters } from "./save-intent";

export const bytes = 512 * 1024 * 1024;
type Lookup = Awaited<ReturnType<typeof setup>>;

export async function writers(
	f: DeliveryFixture,
	{ job, slots, tracker, controls, timers }: Lookup,
) {
	const row = await job();
	if (!row) throw Error("No completed pair");
	const pending = await slots();
	const permits = new Map<number, string>();
	const enabled = () => controls.enabled;
	const store = seedancePairWriters(f.db, enabled, tracker.ready);
	const clock = () => controls.time;
	type Claim = typeof tracker.claimReplacement;
	const reserve = (slot: PairSlot, onReserve?: () => void, claim: Claim = store.claimPairStaged) =>
		claim(
			{ job: row, ...slot },
			{
				clock,
				limit: imageStagingLimit,
				canSchedule: (_, member) => member === 0 || !permits.has(member.position),
				reserveWriter(token) {
					permits.set(slot.position, token);
					onReserve?.();
					return () => {
						expect(permits.get(slot.position)).toBe(token);
						permits.delete(slot.position);
					};
				},
			},
		);
	async function take(slot: PairSlot, claim: Claim = store.claimPairStaged) {
		const writer = await reserve(slot, undefined, claim);
		if (!writer || typeof writer === "string") throw Error("Missing Seedance writer");
		expect(writer).toMatchObject(slot);
		return writer;
	}
	return {
		row,
		clock,
		store,
		tracker,
		timers,
		pending,
		permits,
		reserve,
		take,
		controls,
		slots,
		check: (writer: PairWriter, sample = clock) => store.revalidate(writer, sample),
		release: store.releasePairStaged,
	};
}

export async function completed(f: DeliveryFixture, model = models[0]) {
	const read = await setup(f, model);
	const { task, claim, controls, poll, lookup } = read;
	const direct = model === models[0];
	if (direct) await claim(() => Response.json({ id: task.id, model, object: task.object }));
	else await claim();
	controls.time += 5000;
	await (direct ? poll : lookup)();
	await read.record(2, [model]);
	return writers(f, read);
}
