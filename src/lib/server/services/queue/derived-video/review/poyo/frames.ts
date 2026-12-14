import type { VideoQueueRow } from "../../../../../../shared/media-catalog/queue-row";
import { labelFrameLimits } from "../../../../../../shared/video-studio/frame-limits";
import {
	firstFrameBasis,
	firstFrameFramingFor,
	firstFrameShape,
} from "../../../../../providers/poyo/catalog/frames/first-frame";
import { followingRecord } from "../../../../../providers/poyo/catalog/frames/input-following";
import { cellVerdict } from "../../../../../providers/poyo/catalog/frames/verdict";
import { type CheckedFrame, count } from "../common";

/** A request's frame cell, read from the materialized input on the row's frame fields. */
export function inputVerdict(
	row: Pick<VideoQueueRow, "key" | "cells">,
	input?: Readonly<Record<string, unknown>>,
) {
	const fields = row.cells?.fields ?? [];
	const cell = Object.fromEntries(
		fields.map((field) => [field, input?.[field] as string | number | boolean]),
	);
	return cellVerdict(row.key.model, cell, {}, row.key.operation);
}

/** A bound's ceiling: every frame of the cell, not one frame. */
export const ceiling = (frame: { readonly width: number; readonly height: number }) =>
	`${count(frame.width)} px per edge and ${count(frame.width * frame.height)} px`;

export const galleryLimits = `Gallery saves clips up to ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} px.`;
export const staysWithPoyo =
	"A clip outside Gallery's limits is still charged and stays with Poyo.ai.";

/**
 * The framing statement an input-following frame request binds at Review: the tier's stated
 * shape, and that Poyo.ai states no image-mode frame size. An explicit ratio takes the ratio-row
 * sentence first; a quoted `auto`, or a row with no ratio, says framing follows the frame, and an
 * `auto` only the model maker's pages tie to the frame says whose words those are. A local
 * starting frame states the size Siluet checked; a link says Siluet cannot check it.
 */
export function framingStatement(
	row: Pick<VideoQueueRow, "following" | "key">,
	input?: Readonly<Record<string, unknown>>,
	frame?: CheckedFrame,
) {
	if (!row.following) return null;
	const tier = typeof input?.resolution === "string" ? input.resolution : null;
	const { model, operation } = row.key;
	const c1 = firstFrameFramingFor(model, operation);
	const shape = tier ? firstFrameShape(c1, tier) : null;
	if (!tier || !shape) return null;
	if (c1?.source) {
		const range = c1.happyHorse
			? `${c1.source} documents starting frames from 2:5 to 5:2 at ${tier}.`
			: `At ${tier}, Siluet expects a starting frame between ${shape.label} to fit.`;
		return [
			firstFrameBasis(c1),
			c1.provider ? null : "Poyo.ai has yet to confirm the same output dimensions for its route.",
			range,
			"1080p lacks a qualified starting-frame range.",
			galleryLimits,
			frame
				? `Siluet checked this starting frame: ${frame.width} × ${frame.height}.`
				: "Siluet sends the frame link without opening it.",
			staysWithPoyo,
		]
			.filter(Boolean)
			.join(" ");
	}
	const ratio = typeof input?.aspect_ratio === "string" && /^\d+:\d+$/.test(input.aspect_ratio);
	// An `auto` or `adaptive` that only the model maker's pages tie to the frame is their claim.
	const vendor =
		typeof input?.aspect_ratio === "string" &&
		!!followingRecord(row.key.model, row.key.operation)?.autoSources;
	const first = ratio
		? "Poyo.ai does not say whether the ratio or the starting frame sets this clip's shape."
		: vendor
			? "The model maker's documentation says this value follows the starting frame; Poyo.ai does not say so."
			: "Framing follows the starting frame.";
	return `${first} Gallery saves clips up to ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} px. At ${tier}, Siluet expects a starting frame between ${shape.label} to fit, but Poyo.ai does not state image-mode frame sizes. ${frame ? `Siluet checked this starting frame: ${frame.width} × ${frame.height}.` : "Siluet does not open frame links, so it cannot check this one."} A clip Poyo.ai returns larger is still charged and stays with Poyo.ai.`;
}

/**
 * The maker's expected frame or a named host's ceiling.
 */
export function hostBoundStatement(
	row: Pick<VideoQueueRow, "key" | "cells">,
	input?: Readonly<Record<string, unknown>>,
) {
	const fluxStart =
		row.key.model === "flux-3.1/image-to-video" && row.key.operation === "first-frame-to-video";
	if (row.key.operation !== "text-to-video" && !fluxStart) return null;
	const verdict = inputVerdict(row, input);
	if (
		verdict.state === "offered" &&
		verdict.basis.kind === "stated" &&
		(fluxStart ||
			row.key.model === "flux-3.1/text-to-video" ||
			row.key.model === "flux-3.1-fast/text-to-video")
	) {
		const mapping = fluxStart
			? `Siluet uses the ${input?.resolution === "720p" ? "hd" : "fhd"} dimensions for Poyo.ai’s ${input?.resolution} tier. `
			: "";
		return `${mapping}Black Forest Labs lists ${verdict.frame.width} × ${verdict.frame.height} pixels for this setting. Poyo.ai may return a different size. ${galleryLimits} ${staysWithPoyo}`;
	}
	if (verdict.state !== "offered" || verdict.basis.kind !== "bound" || !verdict.basis.host)
		return null;
	return `Poyo.ai does not state this model's frame size. ${verdict.basis.host}, which serves the same model under its name, documents its clips within ${ceiling(verdict.frame)}. ${galleryLimits} ${staysWithPoyo}`;
}
