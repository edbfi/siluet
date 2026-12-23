import { isDeepStrictEqual } from "node:util";
import type { VideoQueueRow } from "../../../../shared/media-catalog/queue-row";
import { grokFrames, grokReferences } from "../../../../shared/media-catalog/toapis-video-rows";
import type { DerivedVideoDraft } from "../../../../shared/video-studio/derived-video";
import inventory from "../video-rows-inventory.json";
import { admitted, media } from "./contract";
import {
	contractDigest,
	frameCatalog,
	frameErrors,
	frameEvidenceChanged,
	frameStatus,
	reference,
} from "./frame-evidence";

/**
 * Grok Video 1.5 (rule 3): no `client_business_id`, so recovery is uncorrelated (decision 2); the
 * acknowledgement's `object` is `generation.task` (193) and the page links the status guide (232).
 * Its own paid check settled MP4. `disable_nsfw` is declared with eligibility wording (92–101).
 */
// https://docs.toapis.com/docs/en/api-reference/videos/grok-video-1.5/generation
const grokContract = admitted(
	"grok-video-1.5",
	"d1d173d17c0b03925b2498f3cac7d50c0520965dddfeda8d16ce20873e573089",
	{
		seconds: 15,
		quote:
			"Supported range is `1`–`15` seconds; the available maximum depends on the selected mode and account tier.",
	},
	{
		// Text mode is set explicitly, as the page asks of new requests (25, 50–52).
		fixed: { video_generation_mode: "text_to_video", disable_nsfw: false },
		d4: { d4: "declared" },
		accountRegion: true,
		containerChecked: true,
		recovery: "uncorrelated",
		submitObjects: ["generation.task"],
		recorded: [
			media("image", "string", 56, "One first-frame URL."),
			media("input_reference", "string", 62, "String alias for the first-frame URL."),
			media("last_frame", "string", 66, "Last-frame URL."),
			media("reference_images", "array", 70, "1-7 reference URLs", 7),
		],
	},
);

export const grokContracts = {
	"grok-video-1.5": grokContract,
};

const pins: Record<string, string> = {
	"image-reference-to-video": "267f8070e5f49836019f63271da0b2230c1775659a9d3a4e1934d2607d45b967",
	"first-frame-to-video": "bf46326e5e2b2de38074cce88b284c44731c38c4b1453e71042256eaed3305e3",
	"first-and-last-frame-to-video":
		"8816ca80bdaeb1fc6e88211bd52fa5c9a66c7e073b81fcbe40140aa3614b5292",
};

// The ending frame is optional in first-frame mode (66, 170–183).
export const grokFrameCandidates = grokFrames.map((row) => {
	const { key } = row;
	const paired = key.operation === "first-and-last-frame-to-video";
	const note = {
		key,
		page: grokContract.page.sha256,
		reviewed: "2026-12-16",
		statusGuide: frameStatus,
	};
	const descriptor = {
		...grokContract,
		...row,
		catalog: frameCatalog,
		errorGuide: frameErrors,
		source: `${reference}/videos/grok-video-1.5/generation`,
		countNote: { ...note, lines: [19, 25, 48, 52, 66, 185, 232], statusLines: [395, 397, 501] },
		recoveryNote: { ...note, lines: [149, 187, 193, 197, 220, 232] },
		framingNote: {
			key,
			page: note.page,
			reviewed: note.reviewed,
			lines: paired ? [66, 84, 90, 170, 183] : [56, 84, 90, 141, 145],
			quote: "Video aspect ratio, default `16:9`.",
		},
		fixed: { video_generation_mode: "first_frame_image_to_video", disable_nsfw: false },
		frames: row.frames.map(({ role }) =>
			role === "start"
				? { role, wire: "image", quote: "One first-frame URL." }
				: { role, wire: "last_frame", quote: "Last-frame URL." },
		),
		recorded: grokContract.recorded?.filter(
			({ wire }) => wire !== "image" && (!paired || wire !== "last_frame"),
		),
		rateKey: null,
	} as const;
	return { ...descriptor, contract: contractDigest(descriptor) } satisfies VideoQueueRow;
});

// Even a single reference requires the reference selector (generation 23–25, 52).
const referenceNote = {
	key: grokReferences.key,
	page: grokContract.page.sha256,
	reviewed: "2026-12-16",
	statusGuide: frameStatus,
};
const referenceDescriptor = {
	...grokContract,
	...grokReferences,
	catalog: frameCatalog,
	errorGuide: frameErrors,
	source: `${reference}/videos/grok-video-1.5/generation`,
	countNote: {
		...referenceNote,
		lines: [23, 25, 48, 52, 70, 153, 167, 185, 232],
		statusLines: [395, 397, 501],
	},
	recoveryNote: { ...referenceNote, lines: [167, 187, 193, 197, 220, 232] },
	fixed: { video_generation_mode: "reference_images_to_video", disable_nsfw: false },
	recorded: grokContract.recorded?.filter(({ wire }) => wire !== "reference_images"),
	references: {
		...grokReferences.references,
		wire: "reference_images",
		documentedMax: grokReferences.references.max,
		localMax: 0,
	},
	rateKey: null,
} as const;
export const grokReferenceCandidate = {
	...referenceDescriptor,
	contract: contractDigest(referenceDescriptor),
} satisfies VideoQueueRow;

function evidenceChanged(
	row: VideoQueueRow,
	candidate: typeof grokReferenceCandidate | (typeof grokFrameCandidates)[number] | undefined,
) {
	const key = row.key;
	return (
		!candidate ||
		inventory.text.find((entry) => entry.model === key.model)?.accessed !==
			candidate.page.accessed ||
		frameEvidenceChanged(
			row,
			{
				source: candidate.source,
				page: candidate.page.sha256,
				record: "00ca43c2d8e294fef611a70f1a4d9d292bd31dcaadbafde0b71ce0fac374b991",
			},
			pins[candidate.key.operation],
		)
	);
}

export function grokReferenceEvidenceProblem(row: VideoQueueRow) {
	return evidenceChanged(row, grokReferenceCandidate)
		? "Grok reference evidence changed. Review and Queue are on hold."
		: null;
}

export function grokFrameEvidenceProblem(row: VideoQueueRow) {
	const candidate = grokFrameCandidates.find((item) => item.key.operation === row.key.operation);
	return evidenceChanged(row, candidate)
		? "Grok frame evidence changed. Review and Queue are on hold."
		: null;
}

export function grokReferenceBodyProblem(body: unknown, draft: DerivedVideoDraft) {
	const { duration, resolution, aspect_ratio } = draft.options;
	return !isDeepStrictEqual(body, {
		model: "grok-video-1.5",
		prompt: draft.prompt,
		video_generation_mode: "reference_images_to_video",
		reference_images: draft.references,
		duration,
		resolution,
		aspect_ratio,
		disable_nsfw: false,
	});
}

export function grokFrameBodyProblem(body: unknown, draft: DerivedVideoDraft) {
	const { duration, resolution, aspect_ratio } = draft.options;
	return !isDeepStrictEqual(body, {
		model: "grok-video-1.5",
		prompt: draft.prompt,
		video_generation_mode: "first_frame_image_to_video",
		image: draft.frames?.[0],
		...(draft.operation === "first-and-last-frame-to-video" && { last_frame: draft.frames?.[1] }),
		duration,
		resolution,
		aspect_ratio,
		disable_nsfw: false,
	});
}
