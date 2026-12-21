import { isDeepStrictEqual } from "node:util";
import type { VideoQueueRow } from "../../../../shared/media-catalog/queue-row";
import { isKling4Model, isKlingFlashFrame } from "../../../../shared/media-catalog/toapis-kling4";
import {
	kling4ReferenceRows,
	klingFlashFrame,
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
// Media operations with that reply need a lookup by reserved business ID (83).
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

// https://docs.toapis.com/docs/en/api-reference/videos/kling-4.0/generation
// Images alone are allowed (18, 59, 88). The worked example also includes video.
export const kling4ReferenceCandidates = kling4ReferenceRows.map((row) => {
	const { model } = row.key;
	if (!isKling4Model(model)) throw Error(model);
	const contract = klingContracts[model];
	const referenceNote = {
		key: row.key,
		page: contract.page.sha256,
		reviewed: "2026-12-21",
		statusGuide: frameStatus,
	};
	const referenceDescriptor = {
		...contract,
		...row,
		source: `${reference}/videos/${model}/generation`,
		catalog: frameCatalog,
		errorGuide: frameErrors,
		submitObjects: descriptor.submitObjects,
		submitStatuses: descriptor.submitStatuses,
		countNote: {
			...referenceNote,
			lines:
				model === "kling-4.0"
					? [7, 18, 33, 55, 59, 88, 122, 141, 192, 215]
					: [7, 18, 33, 55, 59, 88, 108, 127, 165, 188],
			statusLines: descriptor.countNote.statusLines,
		},
		recoveryNote: {
			...referenceNote,
			lines: model === "kling-4.0" ? [83, 197, 207] : [83, 170, 180],
		},
		recorded: contract.recorded
			?.filter(({ wire }) => wire !== "image_urls")
			.map((field) => (field.wire === "metadata" ? { ...field, reason: "held" as const } : field)),
		references: {
			...row.references,
			wire: "image_urls",
			documentedMax: row.references.max,
			localMax: 0,
		},
		rateKey: null,
	} as const;
	return {
		...referenceDescriptor,
		contract: contractDigest(referenceDescriptor),
	} satisfies VideoQueueRow;
});

export function kling4MediaEvidenceProblem(row: VideoQueueRow, statusGuide?: string) {
	const { model } = row.key;
	const frame = isKlingFlashFrame(row.key);
	const standard = model === "kling-4.0";
	const evidence = standard
		? {
				source: `${reference}/videos/kling-4.0/generation`,
				page: klingContracts["kling-4.0"].page.sha256,
				record: "2d4e652551c78a74793ace7be98a045dab42fe01d6f96d358319df822b167c04",
			}
		: {
				source,
				page: note.page,
				record: "06cfdb60d7954e224b07278986f92b0fc7dee25ea7106f23ddccd2c2cf286894",
			};
	const expected = standard
		? "10b595edd7c464665101db3e59eaf37f71b27af5267165a26bc4988e260006b9"
		: frame
			? "cfaa52a55e231003f575c433da21501e908a9c094b897a291eb6a789fe8dc546"
			: "b363cece297579d331ac976642a4c50942361d8bc539b5caeb30d56d1f5be392";
	if (
		inventory.text.find((entry) => entry.model === model)?.accessed !== row.page?.accessed ||
		frameEvidenceChanged(row, evidence, expected, statusGuide) ||
		(!standard && (statedShape("720p")?.ratio ?? 0) < 2.5)
	)
		return frame
			? "Kling 4.0 Flash starting frames require current evidence."
			: standard
				? "Kling 4.0 references require current evidence."
				: "Kling 4.0 Flash references require current evidence.";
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

export function kling4ReferenceBodyProblem(
	row: VideoQueueRow,
	body: Readonly<Record<string, unknown>>,
	draft: DerivedVideoDraft,
) {
	const { duration, aspect_ratio, watermark } = draft.options;
	return !isDeepStrictEqual(body, {
		model: row.key.model,
		prompt: draft.prompt,
		duration,
		aspect_ratio,
		watermark,
		resolution: row.key.model === "kling-4.0" ? draft.options.resolution : "720p",
		dynamic_range: "sdr",
		disable_nsfw: false,
		image_urls: draft.references,
	});
}
