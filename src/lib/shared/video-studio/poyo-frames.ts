// Poyo.ai frame rows' own copy (G8): role labels and the request fields a row's frame slots send.
// Seedance's ToAPIs keyframe copy (keyframes.ts) names another provider's terms and is not reused.
import { parseReferenceUrl } from "../image-studio/references";
import type { FrameRole, FrameSlot } from "../media-catalog/frame-roles";

/** What the composer, Review, the request preview and Jobs call each frame. */
export const poyoFrameLabels: Readonly<Record<FrameRole, string>> = {
	start: "Starting frame",
	end: "Ending frame",
};

/** The hint under each frame field: the URL rule, and that Siluet never opens the link. */
export const poyoFrameHint =
	"Public HTTP or HTTPS image URL. Siluet sends it to Poyo.ai exactly as entered and never opens it.";

/** Why one frame value cannot be sent, or null. Nothing is fetched. */
export function poyoFrameProblem(role: FrameRole, value: string): string | null {
	const label = poyoFrameLabels[role];
	if (!value.trim()) return `Enter a public URL for the ${label.toLowerCase()}.`;
	if (!parseReferenceUrl(value))
		return `${label} requires a public HTTP or HTTPS URL without credentials.`;
	return null;
}

/** Review names each frame by role and host; the complete URL never returns. */
export function poyoFrameLabelsFor(
	slots: readonly Pick<FrameSlot, "role">[],
	values: readonly string[],
) {
	return slots.map(
		({ role }, index) =>
			`${poyoFrameLabels[role]} · ${parseReferenceUrl(values[index] ?? "")?.hostname ?? "unknown host"}`,
	);
}

/**
 * The request fields a row's frame slots send: an array wire takes its slots in index order, and a
 * scalar wire such as `start_image_url` its one value. `values` are in the slots' role order.
 */
export function frameInput(
	slots: readonly Omit<FrameSlot, "quote">[],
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
