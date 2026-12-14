import { c2Key, c2Options } from "../../../../src/lib/server/providers/poyo/c2-qualification";
import {
	firstFrameFramingFor,
	firstFrameShape,
} from "../../../../src/lib/server/providers/poyo/catalog/frames/first-frame";
import { followingRecord } from "../../../../src/lib/server/providers/poyo/catalog/frames/input-following";
import {
	areaTiers,
	codecReason,
	textAutoNotes,
} from "../../../../src/lib/server/providers/poyo/catalog/frames/tiers";
import type { HeldCell, OfferedCells } from "../../../../src/lib/shared/video-studio/cells";
import { statedShape } from "../../../../src/lib/shared/video-studio/frame-shape";
import { type Key, sameKey } from "../../assignment";
import type { CoverageItem } from "../../coverage/items";

/** A documented text-mode auto ratio is evaluated at 16:9. */
export function poyoFrameRatio(key: Key, ratio: string | undefined) {
	return ratio?.toLowerCase() === "auto" &&
		key.operation === "text-to-video" &&
		textAutoNotes.some((note) => note.model === key.model)
		? "16:9"
		: ratio;
}

export function poyoFrameHeld(
	key: Key,
	held: HeldCell,
	tier: string | undefined,
	ratio: string | undefined,
) {
	if (held.state === "pending" && held.reason === codecReason) return true;
	if (tier === undefined) return false;
	const c1 = firstFrameFramingFor(key.model, key.operation);
	if (c1?.source && !firstFrameShape(c1, tier)) return true;
	if (followingRecord(key.model, key.operation) && statedShape(tier) === null) return true;
	return (
		ratio !== undefined &&
		areaTiers.some(
			(area) =>
				area.model === key.model && area.tier.toLowerCase() === tier && area.ratios.includes(ratio),
		)
	);
}

// C2 lifts one of 54 duration/audio combinations. The other 53
// remain one codec obligation on that cell, even with 1080p offered.
export function c2CellItems(
	key: Key & { verified: boolean },
	slice: string,
	celled: OfferedCells,
): CoverageItem[] {
	if (
		sameKey(key, c2Key) &&
		celled.offered.some(
			(cell) =>
				cell.resolution === c2Options.resolution && cell.aspect_ratio === c2Options.aspect_ratio,
		)
	) {
		const frame = { ...key, slice, option: celled.fields.join(" × ") };
		const pending: CoverageItem = {
			...frame,
			values: '"16:9" × "1080p" × (4 s with audio on or 5–30 s with audio off or on)',
			state: "pending",
			reason: codecReason,
		};
		return [
			pending,
			{
				...frame,
				values: '"16:9" × "1080p" × 4 s with audio off',
				state: "contract-covered",
				reason: "C2 Main 10 BT.709 SDR",
			},
		];
	}
	return [];
}
