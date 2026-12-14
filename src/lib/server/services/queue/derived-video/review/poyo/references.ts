import { orderSentence } from "../../../../../../shared/image-studio/derived-review";
import type { VideoQueueRow } from "../../../../../../shared/media-catalog/queue-row";
import { hintSentence } from "../../../../../../shared/video-studio/poyo-references";
import {
	wanClipLimits,
	wanGuidance,
	wanIntentWarning,
} from "../../../../../../shared/video-studio/wan-guidance";
import { explicitRatios } from "../../../../../providers/poyo/catalog/frames/explicit-ratios";
import { ceiling, galleryLimits, inputVerdict, staysWithPoyo } from "./frames";

/** A model's own words on references Siluet cannot check (G8b). */
const referenceNotes: Readonly<Record<string, string>> = {
	"flux-3.1/reference-to-video":
		"Poyo.ai accepts PNG, JPEG or WebP up to 20 MB each. Siluet cannot check these links. Black Forest Labs sets a shared limit on duration and references. Poyo.ai does not publish that limit and may refuse the combination.",
	"h3-max":
		"H3 Max accepts reference images shaped 1:1, 4:3, 3:4, 16:9, 9:16, 5:2 or 2:5. Siluet does not open reference links, so it cannot check their shape, format or file size, and Poyo.ai may refuse them. Poyo.ai rejects a request whose references it cannot use, and Siluet does not resend it.",
};

/**
 * The statements a reference request binds at Review (G8b): the frame Siluet
 * expects at the chosen tier and ratio, read from the cell's verdict, and whose documentation
 * supports the size and ratio; the order promise or caveat; the prompt's names for the references sent;
 * and the model's own note. Null on a row without references.
 */
export function referenceStatements(
	row: Pick<VideoQueueRow, "key" | "references" | "cells">,
	input?: Readonly<Record<string, unknown>>,
) {
	const { references } = row;
	if (!references) return null;
	const verdict = inputVerdict(row, input);
	const at = [input?.resolution, input?.aspect_ratio].filter((value) => value !== undefined);
	const vendor = explicitRatios.find(
		({ model, operations, source }) =>
			model === row.key.model && operations.includes(row.key.operation) && source.kind === "vendor",
	)?.source;
	const whose =
		vendor?.kind === "vendor"
			? vendor.host
				? `${vendor.host}'s documentation, which serves the same model under its name${vendor.maker ? `, and ${vendor.maker}'s, the model maker's` : ""}`
				: "the model maker's documentation"
			: null;
	// A host's tier read by its label is not the size the host lists (Runway's 640 × 640 at 480p and
	// 1:1), so Review names whose list fits Gallery's limits rather than a nominal size; a bound is a
	// ceiling on every frame of the cell, not one frame.
	const expected =
		verdict.state !== "offered"
			? null
			: verdict.basis.kind === "label" && vendor?.kind === "vendor" && vendor.host
				? `${vendor.host}'s documentation lists a size within those limits`
				: verdict.basis.kind === "bound"
					? `Siluet expects a clip within ${ceiling(verdict.frame)}`
					: `Siluet expects a ${verdict.frame.width} × ${verdict.frame.height} clip`;
	const guidance = wanGuidance(row.key) && Array.isArray(input?.reference_video_urls);
	let frame = expected
		? `${whose ? `Siluet infers the fixed ratios for ${guidance ? "video guidance" : "image references"} from ${whose}; Poyo.ai does not state them. ` : ""}${galleryLimits} At ${at.join(" and ")}, ${expected}, but Poyo.ai does not state reference-mode frame sizes. ${staysWithPoyo}`
		: null;
	if (guidance)
		return [
			...(frame ? [frame] : []),
			wanClipLimits,
			wanIntentWarning,
			"Queue sends the complete link to Poyo.ai. The model maker documents H.264 MP4 output. Poyo.ai may pass through a MOV source. A returned MOV can still be charged and Gallery cannot save it.",
		];
	const flux =
		row.key.model === "flux-3.1/reference-to-video" && row.key.operation === "reference-to-video";
	if (flux && verdict.state === "offered") {
		const pixels = `${verdict.frame.width} × ${verdict.frame.height}`;
		const source =
			input?.resolution === "720p" && input.aspect_ratio === "16:9"
				? `Poyo.ai lists ${pixels} pixels at 720p and 16:9.`
				: `Siluet uses Black Forest Labs’ ${input?.resolution === "720p" ? "hd" : "fhd"} dimensions for Poyo.ai’s ${input?.resolution} tier. At ${input?.aspect_ratio}, Siluet expects a ${pixels} clip. Poyo.ai may return a different size.`;
		frame = `${source} ${galleryLimits} ${staysWithPoyo}`;
	}
	const sent = input?.[references.wire];
	return [
		frame,
		orderSentence(references),
		hintSentence(references, Array.isArray(sent) ? sent.length : references.min),
		referenceNotes[row.key.model] ?? null,
	].filter((statement): statement is string => !!statement);
}
