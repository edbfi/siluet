import { isDeepStrictEqual } from "node:util";
import type { VideoQueueRow } from "../../../../shared/media-catalog/queue-row";
import { wan26Frame } from "../../../../shared/media-catalog/toapis-video-rows";
import type { DerivedVideoDraft } from "../../../../shared/video-studio/derived-video";
import inventory from "../video-rows-inventory.json";
import {
	contractDigest,
	frameCatalog,
	frameErrors,
	frameEvidenceChanged,
	frameStatus,
	reference,
} from "./frame-evidence";
import { wanContracts } from "./wan";

const { key } = wan26Frame;
const base = wanContracts["wan2.6"];
const source = `${reference}/videos/wan2.6/generation`;
const note = { key, page: base.page.sha256, reviewed: "2026-12-16", statusGuide: frameStatus };
// The shared reply section and lack of an independent lookup justify accepting
// the recorded text label for polling this operation. Rule 4 covers only MP4.
const acknowledgementNote = {
	...note,
	lines: [21, 29, 197, 205, 214, 217, 229, 244, 254, 384, 397],
	record: "7a742cab07e1b741067162a8429be417908ad26bcba68d4eee2d0d0e0f74d78c",
};
const descriptor = {
	...base,
	...wan26Frame,
	source,
	catalog: frameCatalog,
	errorGuide: frameErrors,
	acknowledgementNote,
	submitObjects: ["video", "generation.task"],
	submitStatuses: ["queued", "in_progress", "completed", "failed"],
	countNote: {
		...note,
		lines: [28, 61, 197, 229, 244, 254, 384, 397],
		statusLines: [395, 397, 501],
	},
	recoveryNote: { ...note, lines: [45, 148, 185, 197, 205, 294] },
	framingNote: {
		...note,
		lines: [74, 76, 90, 102, 187, 191, 195, 244, 254],
		quote: "When `resolution` is provided, `resolution` takes precedence.",
	},
	frames: [
		{
			role: "start",
			wire: "image_urls",
			index: 0,
			quote: "Reference image URL array for image-to-video mode (only supports 1 image)",
		},
	],
	recorded: base.recorded?.filter(
		({ wire, reason }) => reason === "alias" || wire === "metadata.reference_urls",
	),
	rateKey: null,
} as const;
export const wan26FrameCandidate = {
	...descriptor,
	contract: contractDigest(descriptor),
} satisfies VideoQueueRow;

export function wan26EvidenceProblem(row: VideoQueueRow, statusGuide?: string) {
	if (
		inventory.text.find((entry) => entry.model === key.model)?.accessed !==
			descriptor.page.accessed ||
		frameEvidenceChanged(
			row,
			{ source, page: note.page, record: acknowledgementNote.record },
			row.key.operation === "text-to-video"
				? "98305b6a0b9e2253ca5027d2ed0666332b83ccfddc7a0edbd8460e0deaf11a0e"
				: "a5f42af8c93fe8be72df4766ffdcdcab7dc8c1463cafb75f1cedcbbba0fa42bd",
			statusGuide,
		)
	)
		return "Wan 2.6 requests for this operation require current evidence.";
	return null;
}

export function wan26FrameBodyProblem(
	body: Readonly<Record<string, unknown>>,
	draft: DerivedVideoDraft,
) {
	const {
		duration,
		resolution,
		aspect_ratio,
		audio,
		prompt_extend,
		watermark,
		seed,
		"metadata.negative_prompt": negative_prompt,
		"metadata.template": template,
	} = draft.options;
	const audio_url = draft.referenceAudio;
	return !isDeepStrictEqual(body, {
		model: key.model,
		...(draft.prompt && { prompt: draft.prompt }),
		image_urls: [draft.frames?.[0]],
		duration,
		resolution,
		audio,
		prompt_extend,
		watermark,
		disable_nsfw: false,
		...(aspect_ratio && { aspect_ratio }),
		...(seed !== undefined && { seed }),
		...((negative_prompt || template || audio_url) && {
			metadata: {
				...(negative_prompt && { negative_prompt }),
				...(template && { template }),
				...(audio_url && { audio_url }),
			},
		}),
	});
}
