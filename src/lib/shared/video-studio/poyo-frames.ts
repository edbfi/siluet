// Poyo.ai frame rows' own copy (G8): role labels and the request fields a row's frame slots send.
// Seedance's ToAPIs keyframe copy (keyframes.ts) names another provider's terms and is not reused.
import type { FrameRole, FrameSlot } from "../media-catalog/frame-roles";

/** What the composer, Review, the request preview and Jobs call each frame. */
export const poyoFrameLabels: Readonly<Record<FrameRole, string>> = {
	start: "Starting frame",
	end: "Ending frame",
};

/**
 * The request fields a row's frame slots send: an array wire takes its slots in index order, and a
 * scalar wire such as `start_image_url` its one value. `values` are in the slots' role order.
 */
export function frameInput(
	slots: readonly FrameSlot[],
	values: readonly string[],
): Record<string, string | string[]> {
	const input: Record<string, string | string[]> = {};
	const arrays = new Map<string, { index: number; value: string }[]>();
	for (const [position, slot] of slots.entries()) {
		const value = values[position];
		if (slot.index === undefined) input[slot.wire] = value;
		else arrays.set(slot.wire, [...(arrays.get(slot.wire) ?? []), { index: slot.index, value }]);
	}
	for (const [wire, items] of arrays)
		input[wire] = items.sort((a, b) => a.index - b.index).map(({ value }) => value);
	return input;
}
