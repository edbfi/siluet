import { seedreamEligibilityNote } from "../../../../../../shared/image-studio/seedream-options";
import { happyWanFrame } from "../../../../../../shared/media-catalog/happywan";
import type { VideoQueueRow } from "../../../../../../shared/media-catalog/queue-row";
import { toapisAccessNote } from "../../../../../../shared/media-catalog/review-evidence";
import {
	labelFrameLimits,
	videoByteLimit,
} from "../../../../../../shared/video-studio/frame-limits";
import { saveAllowanceSeconds } from "../../../../../../shared/video-studio/save-profile";
import { count, type DerivedVideoWording, referenceSummary } from "../common";
import {
	scalarWording,
	toapisVideoPage,
	unknownTotalAcceptance,
	unstatedCountDisclosure,
} from "./disclosures";

// HappyWan generation 56, 88–114, 132, 140–151, 207–222 and 286–300. The pixel
// table applies to the selected ratio. Frame links carry separate advice.
export function happyWanFraming(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
	originalFrame?: string,
) {
	const pixels = happyWanFrame(input);
	return [
		row.references &&
			`${referenceSummary(undefined, { images: input?.reference_images, audio: input?.audio_with_roles })}${input?.audio_with_roles ? "" : " · 0 audio references"}.`,
		row.references &&
			"Images guide the content. Use Image 1, Image 2 and so on, and Audio 1 independently. Whether ToAPIs accepts repeated images is unknown. It lists JPEG/JPG, PNG (opaque recommended), BMP, WebP, HEIC, HEIF, TIFF and GIF up to 30 MB each, 240–8,000 px per side and at most 8:1. GIF handling is unspecified.",
		row.references &&
			"Use WAV or MP3 up to 15 MB, 2–45 seconds. Siluet offers one audio link because it cannot check the 45-second total across up to ten clips. If you add audio guidance, Siluet sends it even for silent output. Its effect then is unknown.",
		originalFrame ??
			(pixels &&
				`At ${pixels.cell.resolution} and ${pixels.cell.ratio}, ToAPIs lists ${count(pixels.width)} × ${count(pixels.height)} px.`),
		row.frames &&
			originalFrame &&
			pixels &&
			"ToAPIs recommends adaptive framing. A fixed ratio may crop or pad the input or produce a different frame.",
		row.frames &&
			!originalFrame &&
			"ToAPIs recommends adaptive framing and shows no fixed-ratio frame example. A fixed ratio may crop or pad the input or produce a different frame that Gallery cannot save.",
		(row.frames || row.references) &&
			"ToAPIs receives the full links, including signed queries and fragments. Siluet never opens them and cannot check their contents.",
		row.frames &&
			"ToAPIs lists JPEG/JPG, PNG (opaque recommended), BMP, WebP, HEIC, HEIF, TIFF and GIF for reference_images, up to 30 MB each, 240–8,000 px per side and at most 8:1. It does not say whether these limits apply to image_with_roles. For GIF frames, ToAPIs uses only the first image.",
	]
		.filter(Boolean)
		.join(" ");
}

export function happyWanWording(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
): DerivedVideoWording {
	const framing = happyWanFraming(row, input);
	const scalarOptions = scalarWording(row, input);
	if (input?.duration === -1)
		scalarOptions.push(
			"Smart duration. ToAPIs chooses the length, reserves credits for up to 45 seconds of output and settles on the actual duration.",
		);
	const prime = row.key.model === "happywan-prime";
	return {
		samePath: `HappyWan Standard is the ToAPIs representative for ${row.key.operation} in offline fixtures. Options from ToAPIs’ API reference read ${row.page?.accessed} (${row.page?.sha256}).${prime ? " Prime uses the same request path. Prime was not tested individually." : ""}`,
		evidence: row.page && {
			url: `${toapisVideoPage}/happywan/generation`,
			date: row.page.accessed,
			title: "HappyWan API reference",
		},
		routing:
			"After a lost or unexpected reply, Siluet cannot track a task you may be charged for. ToAPIs has no documented lookup for this request. Siluet never sends the request again. ToAPIs may truncate the prompt because it does not specify how it counts the 25,000 characters.",
		framing: framing || null,
		d4: [seedreamEligibilityNote],
		output: `${unstatedCountDisclosure} MP4 and the default 24 fps give no guarantee of codec or file size.`,
		save: `Gallery saves MP4 clips up to ${row.save?.seconds} seconds plus ${saveAllowanceSeconds} second for rounding. It accepts AVC SDR with optional AAC-LC audio, up to ${count(videoByteLimit / (1024 * 1024))} MiB, ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} total pixels. A billable clip outside those limits stays with ToAPIs.`,
		scalarOptions,
		access: toapisAccessNote,
		references: null,
		price: row.references
			? "Input video is 0 seconds. Output audio on or off costs the same. Reference audio pricing, the rate and the maximum total are unknown."
			: (row.unpriced ?? null),
		acceptance: unknownTotalAcceptance,
		terms:
			"I accept Gallery’s Save limits and the risk of a charge for an unsaved clip. I authorize one potentially billable submission with no uploads and no submission retries.",
	};
}
