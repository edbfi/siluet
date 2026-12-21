import { expect } from "bun:test";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { retimeClip } from "../../../../../tests/fixtures/video/mp4-boxes";
import { setup } from "../jobs/pair-handoff.fixture";
import { jpeg } from "../media-cleanup/original.fixture";
import { createGallery } from "./gallery";
import type { DeliveryFixture } from "./original-delivery.fixture";
import { pairVerification } from "./pair-verification";
import { createSlots } from "./slots";

const second = await fs.readFile(
	join(import.meta.dir, "../../../../../tests/fixtures/video/text-frames/2206x946-24.mp4"),
);
export const clip = retimeClip(second, 46);
export const shortClip = retimeClip(second, 2007, 1000);
export const frame = await jpeg();
export function offlineGallery(
	f: DeliveryFixture,
	h: Awaited<ReturnType<typeof setup>>,
	onRemovalCommitted?: (id: string) => Promise<void>,
) {
	return createGallery(f.db, {
		onRemovalCommitted,
		offlinePair: h.jobs.pairWorker && { ...h.jobs.pairWorker, now: () => h.controls.time },
	});
}

export async function captured(f: DeliveryFixture, video = clip, still = frame) {
	const h = await setup(f);
	await h.refresh();
	const writers = [await h.claim(2), await h.claim(1)];
	const save = async (position: 1 | 2) =>
		expect(
			await h.jobs.capturePair?.(writers[2 - position], {
				resolve: async () => "93.184.216.34",
				request: async () => new Response(position === 1 ? video : still),
			}),
		).toBe("saved");
	const slots = createSlots(1);
	const verify = () =>
		pairVerification(
			f.db,
			() => h.controls.enabled,
			() => h.controls.time,
			slots,
		);
	const finish = async (position: 1 | 2) => {
		const local = verify();
		const row = (await local.pending()).find((m) => m.position === position);
		if (!row) throw Error("missing pending original");
		await local.finish(row, new AbortController().signal);
	};
	return { h, slots, save, verify, finish };
}
