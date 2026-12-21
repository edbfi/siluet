import { isDeepStrictEqual } from "node:util";
import type { VideoQueueRow } from "../../../../shared/media-catalog/queue-row";
import { isKlingFlashReference } from "../../../../shared/media-catalog/toapis-kling-flash";
import {
	klingFlashFrame,
	klingFlashReferences,
} from "../../../../shared/media-catalog/toapis-video-rows";
import type { DerivedVideoDraft } from "../../../../shared/video-studio/derived-video";
import { statedShape } from "../../../../shared/video-studio/frame-shape";
import inventory from "../video-rows-inventory.json";
import {
	contractDigest,
	frameCatalog,
	frameErrors,
	frameEvidenceChanged,
	frameStatus,
	reference,
} from "./frame-evidence";
import { klingContracts } from "./kling";

const { key } = klingFlashFrame;
const base = klingContracts["kling-4.0-flash"];
const source = `${reference}/videos/kling-4.0-flash/generation`;
const note = { key, page: base.page.sha256, reviewed: "2026-12-16", statusGuide: frameStatus };
// Rule 4 carries MP4 alone. Rule 7 accepts the observed "video" reply only on text.
// Both media operations with that reply need a lookup by its reserved business ID (83).
const descriptor = {
	...base,
	...klingFlashFrame,
	source,
	catalog: frameCatalog,
	errorGuide: frameErrors,
	submitObjects: ["generation.task"],
	submitStatuses: ["", "queued", "in_progress", "completed", "failed"],
	countNote: { ...note, lines: [19, 67, 90, 129, 144, 165, 188], statusLines: [395, 397, 501] },
	recoveryNote: { ...note, lines: [83, 170, 180] },
	followingNote: { key, reviewed: note.reviewed, page: note.page, lines: [45, 55, 89, 90] },
	frames: [
		{
			role: "start",
			wire: "image_with_roles",
			index: 0,
			quote: "First-frame mode accepts exactly one `first_frame` image",
		},
	],
	recorded: base.recorded?.filter(({ wire }) => wire !== "image_with_roles"),
	rateKey: null,
} as const;
export const klingFlashFrameCandidate = {
	...descriptor,
	contract: contractDigest(descriptor),
} satisfies VideoQueueRow;

const referenceNote = { ...note, key: klingFlashReferences.key, reviewed: "2026-12-21" };
const referenceDescriptor = {
	...base,
	...klingFlashReferences,
	source,
	catalog: frameCatalog,
	errorGuide: frameErrors,
	submitObjects: descriptor.submitObjects,
	submitStatuses: descriptor.submitStatuses,
	countNote: {
		...referenceNote,
		lines: [7, 18, 33, 55, 59, 88, 108, 127, 165, 188],
		statusLines: descriptor.countNote.statusLines,
	},
	recoveryNote: { ...referenceNote, lines: [83, 170, 180] },
	recorded: base.recorded
		?.filter(({ wire }) => wire !== "image_urls")
		.map((field) => (field.wire === "metadata" ? { ...field, reason: "held" as const } : field)),
	references: {
		...klingFlashReferences.references,
		wire: "image_urls",
		documentedMax: klingFlashReferences.references.max,
		localMax: 0,
	},
	rateKey: null,
} as const;
export const klingFlashReferenceCandidate = {
	...referenceDescriptor,
	contract: contractDigest(referenceDescriptor),
} satisfies VideoQueueRow;

export function klingFlashMediaEvidenceProblem(row: VideoQueueRow, statusGuide?: string) {
	if (
		inventory.text.find((entry) => entry.model === key.model)?.accessed !==
			descriptor.page.accessed ||
		frameEvidenceChanged(
			row,
			{
				source,
				page: note.page,
				record: "06cfdb60d7954e224b07278986f92b0fc7dee25ea7106f23ddccd2c2cf286894",
			},
			isKlingFlashReference(row.key)
				? "b363cece297579d331ac976642a4c50942361d8bc539b5caeb30d56d1f5be392"
				: "cfaa52a55e231003f575c433da21501e908a9c094b897a291eb6a789fe8dc546",
			statusGuide,
		) ||
		(statedShape("720p")?.ratio ?? 0) < 2.5
	)
		return isKlingFlashReference(row.key)
			? "Kling 4.0 Flash references require current evidence."
			: "Kling 4.0 Flash starting frames require current evidence.";
	return null;
}

export function klingFlashFrameBodyProblem(
	body: Readonly<Record<string, unknown>>,
	draft: DerivedVideoDraft,
) {
	const { duration, watermark } = draft.options;
	return !isDeepStrictEqual(body, {
		model: key.model,
		prompt: draft.prompt,
		duration,
		watermark,
		resolution: "720p",
		dynamic_range: "sdr",
		disable_nsfw: false,
		image_with_roles: [{ url: draft.frames?.[0], role: "first_frame" }],
	});
}

export function klingFlashReferenceBodyProblem(
	body: Readonly<Record<string, unknown>>,
	draft: DerivedVideoDraft,
) {
	const { duration, aspect_ratio, watermark } = draft.options;
	return !isDeepStrictEqual(body, {
		model: key.model,
		prompt: draft.prompt,
		duration,
		aspect_ratio,
		watermark,
		resolution: "720p",
		dynamic_range: "sdr",
		disable_nsfw: false,
		image_urls: draft.references,
	});
}
