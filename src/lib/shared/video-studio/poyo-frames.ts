// Poyo.ai frame rows' own copy (G8): role labels and the request fields a row's frame slots send.
// Seedance's ToAPIs keyframe copy (keyframes.ts) names another provider's terms and is not reused.
import { parseReferenceUrl } from "../image-studio/references";
import type { FrameRole, FrameSlot } from "../media-catalog/frame-roles";
import type { QueueRow } from "../media-catalog/queue-row";

/** What the composer, Review, the request preview and Jobs call each frame. */
export const poyoFrameLabels: Readonly<Record<FrameRole, string>> = {
	start: "Starting frame",
	end: "Ending frame",
};

/** The hint under each frame field: the URL rule, and that Siluet never opens the link. */
export const poyoFrameHint =
	"Public HTTP or HTTPS image URL. Siluet sends it to Poyo.ai exactly as entered and never opens it.";

/**
 * The composer's framing note under a frame row's fields. An input-following row's clip follows
 * its starting frame, and with a ratio Review states which sets the shape at the chosen value; an
 * explicit-ratio row's chosen ratio sets it.
 */
export function poyoFrameNote(
	row: Pick<QueueRow, "following"> & { readonly fields: readonly { readonly wire: string }[] },
) {
	if (!row.following) return "The chosen ratio sets this clip's shape.";
	return row.fields.some(({ wire }) => wire === "aspect_ratio")
		? "Review states what sets this clip's framing."
		: "Framing follows the starting frame.";
}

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

/**
 * The frame size a row's Poyo.ai docs quote, in MB, where they quote one (G8c): 30 MB for H3 Max
 * (its rendered page, read 2026-11-30) and Seedance 2, 2 Fast and 2.5 Flash, 10 MB for Veo 3.1
 * Fast and Quality and Seedance 1.5 Pro (their catalog `image_urls` descriptions; the quotes and
 * their schema digests are in `poyo-frames.test.ts`). Every other frame row states none.
 */
export const frameCaps: Readonly<Record<string, 10 | 30>> = {
	"h3-max": 30,
	"seedance-2": 30,
	"seedance-2-fast": 30,
	"seedance-2.5-flash": 30,
	"veo3.1-fast": 10,
	"veo3.1-quality": 10,
	"seedance-1.5-pro": 10,
};

/** Siluet's Poyo.ai upload limit for one local frame, in bytes (`fileByteLimit.poyo`). */
const uploadLimit = 10_000_000;

/** The sentence naming a row's quoted frame size above Siluet's limit, or null. */
function largerCap(model: string) {
	if (frameCaps[model] !== 30) return null;
	return model === "h3-max"
		? "H3 Max's page accepts frames up to 30 MB (read 2026-11-30)."
		: "Poyo.ai documents frames up to 30 MB for this model.";
}

/** What a frame slot states before a file is chosen: both limits, and a larger quoted cap. */
export function frameLimitNote(model: string) {
	return [
		"Frames upload to Poyo.ai's file service, up to 10,000,000 bytes (10 MB) each. This is Siluet's upload limit; the service states none for images. Siluet first prepares files up to 16 MiB.",
		largerCap(model),
	]
		.filter(Boolean)
		.join(" ");
}

/** A size in MB rounded up to one decimal, so a file over the limit never reads as the limit. */
const megabytesUp = (bytes: number) => `${(Math.ceil(bytes / 100_000) / 10).toFixed(1)} MB`;

/**
 * The 413 a frame over Siluet's upload limit answers: the limit, the frame's size, and advice by
 * the row's quoted cap. Only a row that quotes more than 10 MB, and still queues frame links,
 * suggests a link.
 */
export function frameLimitMessage(answer: unknown, model: string, { links = true } = {}) {
	const { size, position } = (answer ?? {}) as Record<string, unknown>;
	const role = position === 2 ? "ending frame" : "starting frame";
	const over =
		typeof size === "number" && Number.isSafeInteger(size)
			? `the ${role} is ${size.toLocaleString("en-US")} bytes (${megabytesUp(size)})`
			: `the ${role} is larger`;
	const cap = frameCaps[model];
	const advice =
		cap === 30
			? `Export a smaller image${links ? " or use a public link" : ""}. ${largerCap(model)}`
			: cap === 10
				? "Export a smaller image. Poyo.ai documents frames up to 10 MB for this model."
				: "Export a smaller image. Poyo.ai states no frame size for this model.";
	return `Siluet uploads frames up to ${uploadLimit.toLocaleString("en-US")} bytes (10 MB) to Poyo.ai's file service; ${over}. ${advice}`;
}
