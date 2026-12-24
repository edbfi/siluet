import { expect } from "bun:test";
import { sql } from "drizzle-orm";
import { h264Aac, retimeClip } from "../../../../../tests/fixtures/video/mp4-boxes";
import { seedanceCompletionWork } from "../../db/pair-completion";
import { completed } from "../../db/seedance-pair-staging.fixture";
import { models } from "../queue/seedance-pair.fixture";
import type { DeliveryFixture } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { pairVerification, seedancePairVerification } from "./pair-verification";
import { frame } from "./pair-verification.fixture";
import { createSlots } from "./slots";

export const clip = retimeClip(h264Aac(), 16, 2);
const signal = new AbortController().signal;

export async function setup(f: DeliveryFixture, model = models[0], linked = true) {
	const h = await completed(f, model);
	const imageWriter = await h.take(h.pending[0]);
	const videoWriter = await h.take(h.pending[1]);
	const calls: string[] = [];
	const save = async (position: 1 | 2, body = position === 1 ? clip : frame) => {
		const writer = position === 1 ? videoWriter : imageWriter;
		const result = await h.tracker.capture(writer, {
			resolve: async () => "93.184.216.34",
			async request(url) {
				calls.push(url.pathname);
				return new Response(body);
			},
		});
		expect(result).toBe("saved");
	};
	const slots = createSlots(1);
	const enabled = () => h.controls.enabled;
	const verify = linked
		? h.tracker.verification(slots)
		: seedancePairVerification(f.db, enabled, h.clock, slots);
	const happyWan = pairVerification(f.db, enabled, h.clock, slots);
	const finish = async (position: 1 | 2) => {
		const row = (await verify.pending()).find((m) => m.position === position);
		if (!row) throw Error("Missing pending Seedance original");
		await verify.finish(row, signal);
	};
	return { h, calls, save, verify, happyWan, slots, finish, imageWriter, videoWriter };
}

export const access = (h: Awaited<ReturnType<typeof setup>>["h"]) => ({
	now: h.clock,
	enabled: () => h.controls.enabled,
	reading: () => false,
});

export async function damaged(f: DeliveryFixture, model = models[0]) {
	const setupPair = await setup(f, model);
	const { h, save, finish } = setupPair;
	const position = model === models[0] ? 2 : 1;
	const body = position === 2 ? frame.subarray(0, -2) : clip.subarray(0, -1);
	await save(position, body);
	await finish(position);
	const [prior] = await originalStorage(f.db).list(h.row.id);
	const rank = (await h.slots()).find((m) => m.position === position);
	if (!rank) throw Error("No replacement rank");
	const slot = { ...rank, previousRevision: prior.revision };
	h.controls.time = slot.due;
	const charged = () =>
		f.db.use((db) =>
			db.get(sql`SELECT bytes,attempt FROM gallery_staging WHERE position=${slot.rank}`),
		);
	return { ...setupPair, slot, prior, body, rank, charged };
}

export async function pendingReplacement(
	f: DeliveryFixture,
	replacement?: typeof frame,
	model = models[0],
) {
	const state = await damaged(f, model);
	const { h, slot, body, save, finish, verify } = state;
	const sibling = slot.position === 1 ? 2 : 1;
	await save(sibling);
	await finish(sibling);
	const writer = await h.take(slot, h.tracker.claimReplacement);
	expect(
		await h.tracker.capture(writer, {
			resolve: async () => "93.184.216.34",
			request: async () => new Response(replacement ?? body),
		}),
	).toBe("saved");
	const [row] = await verify.pending();
	const read = async () => {
		const work = await f.db.use((db) => seedanceCompletionWork(db, h.row.id, h.clock(), "settle"));
		const member = work?.members.find((m) => m.position === slot.position);
		if (!member) throw Error("Missing Seedance member");
		return member;
	};
	return { ...state, writer, row, read };
}
