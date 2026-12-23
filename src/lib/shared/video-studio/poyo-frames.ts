// Poyo.ai frame rows' own copy (G8): role labels and the request fields a row's frame slots send.
// Seedance's ToAPIs keyframe copy (keyframes.ts) names another provider's terms and is not reused.

import { parseReferenceUrl } from "../image-studio/references";
import type { FrameRole, FrameSlot } from "../media-catalog/frame-roles";
import type { QueueKey, VideoComposerRow } from "../media-catalog/queue-row";
import { grouped } from "../text";
import { publicLinkProblem } from "./poyo-references";

/** What the composer, Review, the request preview and Jobs call each frame. */
export const poyoFrameLabels: Readonly<Record<FrameRole, string>> = {
	start: "Starting frame",
	end: "Ending frame",
};

/** The hint under each frame field: the URL rule, and that Siluet never opens the link. */
export const poyoFrameHint =
	"Public HTTP or HTTPS image URL. Siluet sends it to Poyo.ai exactly as entered and never opens it.";

/** The paired example confirms the request, but leaves the output shape open. */
export function seedancePairNote(key: QueueKey) {
	return key.provider === "poyo" &&
		key.model === "seedance-2" &&
		key.operation === "first-and-last-frame-to-video"
		? "Poyo.ai’s example sends a ratio with both frames. It does not say whether the ratio or the starting frame sets the clip’s shape."
		: null;
}

/** The composer's framing note under a frame row's fields. */
export function poyoFrameNote(
	row: Pick<VideoComposerRow, "key" | "following" | "fields" | "cells">,
) {
	const pair = seedancePairNote(row.key);
	if (pair)
		return row.cells?.offered.some((cell) => cell.aspect_ratio === "auto")
			? `${pair} For Auto, Review explains how BytePlus and Runway differ.`
			: pair;
	if (!row.following) return "The chosen ratio sets this clip's shape.";
	return row.fields.some(({ wire }) => wire === "aspect_ratio")
		? "Review states what sets this clip's framing."
		: "Framing follows the starting frame.";
}

/** Why one frame value cannot be sent, or null. Nothing is fetched. */
export function poyoFrameProblem(role: FrameRole, value: string): string | null {
	const label = poyoFrameLabels[role];
	if (!value.trim()) return `Enter a public URL for the ${label.toLowerCase()}.`;
	return publicLinkProblem(label, value);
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
 * Documented frame limits above the local upload cap, in MB (G8c). H3 Max quotes its rendered
 * page and Kling 4.5 its manual. The other caps bind catalog quotes and schema digests in `poyo-frames.test.ts`.
 */
export const frameCaps: Readonly<Record<string, 20 | 30>> = {
	"flux-3.1/image-to-video": 20,
	"h3-max": 30,
	"kling-4.5-preview": 30,
	"seedance-2": 30,
	"seedance-2-fast": 30,
	"seedance-2.5-flash": 30,
};

/** Siluet's Poyo.ai upload limit for one local frame, in bytes (`fileByteLimit.poyo`). */
const uploadLimit = 10_000_000;

export const museFrameLink =
	"Poyo.ai’s guide lists JPEG, PNG or WebP up to 20 MB for a linked starting frame.";

function largerCap(model: string) {
	if (model === "muse-video-2") return museFrameLink;
	if (model === "pixverse-v7")
		return "Poyo.ai documents frames up to 20 MiB and 10,000 px per side. Its guide lists 20 MB.";
	const cap = frameCaps[model];
	if (typeof cap !== "number") return null;
	return model === "h3-max"
		? "H3 Max's page accepts frames up to 30 MB (read 2026-11-30)."
		: `Poyo.ai documents frames up to ${cap} MB for this model.`;
}

export const localFrameLimits =
	"Siluet prepares JPEG and PNG files up to 16 MiB and uploads up to 10,000,000 bytes (10 MB) per frame.";

const standardGuidance = {
	note: "Frames upload to Poyo.ai's file service, up to 10,000,000 bytes (10 MB) each. This is Siluet's upload limit; the service states none for images. Siluet first prepares files up to 16 MiB.",
	advice: "Export a smaller image. Poyo.ai states no frame size for this model.",
} as const;

/** Static guidance shared by the picker and its 413 response. */
export function frameUploadGuidance(model: string, { links = true } = {}) {
	const cap = largerCap(model);
	if (!cap) return standardGuidance;
	if (model === "kling-4.5-preview" || model === "muse-video-2")
		return {
			note: `${localFrameLimits} ${cap}`,
			advice: `Siluet prepares files up to 16 MiB. Export a smaller JPEG or PNG${links ? " or use a public link" : ""}. ${cap}`,
		};
	return {
		note: `${standardGuidance.note} ${cap}`,
		advice: `Export a smaller image${links ? " or use a public link" : ""}. ${cap}`,
	};
}

/** A size in MB rounded up to one decimal, so a file over the limit never reads as the limit. */
const megabytesUp = (bytes: number) => `${(Math.ceil(bytes / 100_000) / 10).toFixed(1)} MB`;

/**
 * The 413 a frame over Siluet's upload limit answers: the limit, the frame's size, and advice by
 * the row's quoted cap. Only a row that quotes more than 10 MB, and still queues frame links,
 * suggests a link.
 */
export function frameLimitMessage(
	answer: unknown,
	guidance?: ReturnType<typeof frameUploadGuidance>,
) {
	const { size, position } = (answer ?? {}) as Record<string, unknown>;
	const role = position === 2 ? "ending frame" : "starting frame";
	const over =
		typeof size === "number" && Number.isSafeInteger(size)
			? `the ${role} is ${grouped(size)} bytes (${megabytesUp(size)})`
			: `the ${role} is larger`;
	return `Siluet uploads frames up to ${grouped(uploadLimit)} bytes (10 MB) to Poyo.ai's file service; ${over}. ${guidance?.advice ?? "Export a smaller image."}`;
}
