import { orderSentence } from "../../../../../../shared/image-studio/derived-review";
import {
	isHappyWanReference,
	isPoyoHappyWan,
} from "../../../../../../shared/media-catalog/poyo-happywan";
import { sameQueueKey, type VideoQueueRow } from "../../../../../../shared/media-catalog/queue-row";
import { omniClips } from "../../../../../../shared/video-studio/omni-clips";
import { hintSentence } from "../../../../../../shared/video-studio/poyo-references";
import { referenceHints } from "../../../../../../shared/video-studio/reference-hints";
import { runwayReference } from "../../../../../../shared/video-studio/runway";
import {
	wanClipLimits,
	wanGuidance,
	wanIntentWarning,
} from "../../../../../../shared/video-studio/wan-guidance";
import { explicitRatios } from "../../../../../providers/poyo/catalog/frames/explicit-ratios";
import { isVeoImage } from "../../../../../providers/poyo/catalog/video/schemas";
import { referenceSummary } from "../common";
import { ceiling, galleryLimits, inputVerdict, staysWithPoyo } from "./frames";

/** A model's own words on references Siluet cannot check (G8b). */
const referenceNotes: Readonly<Record<string, string>> = {
	"flux-3.1/reference-to-video":
		"Poyo.ai accepts PNG, JPEG or WebP up to 20 MB each. Siluet cannot check these links. Black Forest Labs sets a shared limit on duration and references. Poyo.ai does not publish that limit and may refuse the combination.",
	"muse-video-2": referenceHints.muse,
	"pixverse-v7": referenceHints.pixverse,
	"magi-2":
		"Poyo.ai requires directly downloadable public image links. Siluet does not open them. Describe how to use each image in the prompt.",
	"h3-max":
		"H3 Max accepts reference images shaped 1:1, 4:3, 3:4, 16:9, 9:16, 5:2 or 2:5. Siluet does not open reference links, so it cannot check their shape, format or file size, and Poyo.ai may refuse them. Poyo.ai rejects a request whose references it cannot use, and Siluet does not resend it.",
};

function happyWanGuidance(input?: Readonly<Record<string, unknown>>) {
	return input?.reference_audio_urls
		? "Alibaba allows fixed ratios for image and audio guidance. Siluet infers that this also applies on Poyo.ai."
		: "Alibaba allows fixed ratios for image references. Siluet infers that this also applies on Poyo.ai. The images guide content.";
}

/** A tier and ratio alone never predict the dimensions of the delivered clip. */
function referenceEvidence(
	row: Pick<VideoQueueRow, "key" | "cells">,
	input: Readonly<Record<string, unknown>> | undefined,
	guidance: boolean,
) {
	const verdict = inputVerdict(row, input);
	if (verdict.state !== "offered" || !("frame" in verdict)) return null;
	const source = explicitRatios.find(
		({ model, operations }) => model === row.key.model && operations.includes(row.key.operation),
	)?.source;
	const vendor = source?.kind === "vendor" ? source : null;
	const details: string[] = [];
	if (isPoyoHappyWan(row.key)) {
		details.push(happyWanGuidance(input));
	} else if (vendor) {
		const whose =
			[vendor.host, vendor.maker].filter(Boolean).join(" and ") ||
			"the model maker's documentation";
		details.push(
			`Siluet infers the fixed ratios for ${guidance ? "video guidance" : "image references"} from ${whose}.`,
		);
	}
	if (verdict.basis.kind === "stated") {
		const pixels = `${verdict.frame.width} × ${verdict.frame.height}`;
		if (row.key.model === "flux-3.1/reference-to-video") {
			details.push(
				input?.resolution === "720p" && input.aspect_ratio === "16:9"
					? `Poyo.ai lists ${pixels} pixels at 720p and 16:9.`
					: `Black Forest Labs lists ${pixels} pixels for this ratio at ${input?.resolution === "720p" ? "hd" : "fhd"}.`,
			);
		} else details.push(`${vendor?.maker ?? "Poyo.ai"} lists ${pixels} pixels for this setting.`);
	} else if (verdict.basis.kind === "label" && vendor?.host) {
		details.push(`${vendor.host} lists a size within Gallery's limits.`);
	} else if (verdict.basis.kind === "bound") {
		details.push(
			sameQueueKey(row.key, runwayReference)
				? `Siluet estimates up to ${ceiling(verdict.basis)} from Runway’s image-to-video sizes. Poyo.ai may deliver a different size.`
				: `Siluet expects a clip within ${ceiling(verdict.basis)}.`,
		);
	}
	return [...details, galleryLimits, staysWithPoyo].join(" ");
}

export function referenceStatements(
	row: Pick<VideoQueueRow, "key" | "references" | "cells">,
	input?: Readonly<Record<string, unknown>>,
	original = false,
) {
	const { references } = row;
	if (!references) return null;
	const sent = input?.[references.wire];
	const guidance = wanGuidance(row.key) && Array.isArray(input?.reference_video_urls);
	const clips = Array.isArray(input?.reference_video_urls) && omniClips(row.key);
	const summary = referenceSummary(
		input,
		guidance
			? { videos: input?.reference_video_urls }
			: {
					images: sent,
					videos: input?.reference_video_urls,
					audio: input?.reference_audio_urls,
				},
	);
	const evidence = original
		? input?.aspect_ratio === "adaptive"
			? null
			: happyWanGuidance(input)
		: referenceEvidence(row, input, guidance);
	const notes = guidance
		? [
				wanClipLimits,
				wanIntentWarning,
				"Queue sends the complete link to Poyo.ai. The model maker documents H.264 MP4 output. Poyo.ai may pass through a MOV source. A returned MOV can still be charged and Gallery cannot save it.",
			]
		: [
				sameQueueKey(row.key, runwayReference)
					? "Poyo.ai describes this image as guidance. Runway may use it as the opening frame."
					: (!clips || Array.isArray(sent)) && orderSentence(references),
				hintSentence(references, Array.isArray(sent) ? sent.length : references.min),
				isVeoImage(row.key)
					? "Siluet sends public image links to Poyo.ai in full without opening them. References guide the content. Poyo.ai gives no naming or duplicate-acceptance guarantee. Image formats, individual file sizes and the combined limit are unknown."
					: referenceNotes[row.key.model],
				clips &&
					`${referenceHints.lists[`${row.key.model} ${row.key.operation}`]?.guide} Siluet cannot check a clip. Poyo.ai may refuse it, and Siluet does not resend the request.`,
			];
	if (isHappyWanReference(row.key)) {
		notes.push(
			"Siluet cannot check linked files. Poyo.ai may refuse repeated images. Queue sends each full link after trimming surrounding whitespace.",
		);
		if (input?.reference_audio_urls)
			notes.push(
				"Audio1 guides generation. Use a directly downloadable public HTTP or HTTPS MP3 or WAV, up to 15 MB and 2–45 seconds. Poyo.ai allows ten clips totalling up to 45 seconds. Siluet offers one because it cannot measure linked audio.",
				"Reference audio leaves the output rate unchanged. Input video seconds are zero.",
				input.generate_audio
					? "Generate audio is on."
					: "Generate audio is off. This requests a silent video. How audio guidance affects it is unknown.",
			);
		else notes.push("0 audio references.");
	}
	return [summary, evidence, ...notes].filter((statement): statement is string => !!statement);
}
