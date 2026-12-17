import { isDeepStrictEqual } from "node:util";
import { operationRoles } from "../../../../shared/media-catalog/frame-roles";
import {
	type QueueKey,
	sameQueueKey,
	type VideoQueueRow,
} from "../../../../shared/media-catalog/queue-row";
import { flashFrameComposers } from "../../../../shared/media-catalog/toapis-video-rows";
import type { DerivedVideoDraft } from "../../../../shared/video-studio/derived-video";
import { countNoteProblem, countNotes } from "../count-notes";
import inventory from "../video-rows-inventory.json";
import { contractDigest, frameStatus, reference } from "./frame-evidence";
import { seedanceContracts } from "./seedance";

const source = `${reference}/videos/seedance-2-5-flash/generation`;
const page = "d75d19fe902677157f00e018592504a3b0842204d18e3d2473d900a09d534f09";
const base = seedanceContracts["seedance-2-5-flash"];
const reviewed = "2026-12-15";

// G11b. Flash states MP4 and business-ID recovery. Count and mandatory Adaptive
// require a separate decision for each frame operation, independent of Flash text.
export const flashFrameCandidates = flashFrameComposers.map((composer) => {
	const { key } = composer;
	const descriptor = {
		...base,
		...composer,
		source,
		countNote: { key, reviewed, page, statusGuide: frameStatus, lines: [164, 395, 397, 501] },
		framingNote: { key, reviewed, page, lines: [64, 72, 88, 149] },
		fixed: { ...base.fixed, video_operation: "generate", aspect_ratio: "adaptive" },
		frames: composer.frames.map(({ role }, index) => ({
			role,
			index,
			wire: "image_with_roles",
			quote: "Roles: `first_frame`, `last_frame`, or `reference_image`.",
		})),
		recorded: (base.recorded ?? []).filter(
			({ wire }) => wire !== "video_operation" && wire !== "image_with_roles" && wire !== "tools",
		),
	} as const;
	return Object.freeze({ ...descriptor, contract: contractDigest(descriptor) });
}) satisfies readonly VideoQueueRow[];

export const flashFrameDescriptorFor = (key: QueueKey) =>
	flashFrameCandidates.find((candidate) => sameQueueKey(key, candidate.key));
const pins = {
	"first-frame-to-video": "606fd924a70fe9019fa93f91c587c55ac560281ef23ea1fc3beb9650e72cd41c",
	"first-and-last-frame-to-video":
		"c8ac3d2ce845207654fa104e7aa88207f4a2b9fbcf84286ff90047ffa023c9a6",
};

export function flashFrameEvidenceProblem(row: VideoQueueRow, statusGuide?: string) {
	const { contract, ...descriptor } = row;
	const candidate = flashFrameDescriptorFor(row.key);
	const guides = inventory.text.filter((entry) => entry.model === row.key.model);
	const notes = countNotes.filter((note) => note.model === row.key.model);
	if (
		!candidate ||
		!row.countNote ||
		countNoteProblem(row, statusGuide) ||
		guides.length !== 1 ||
		guides[0].disposition !== "covered" ||
		guides[0].source !== source ||
		guides[0].sha256 !== page ||
		notes.length !== 1 ||
		notes[0].page !== page ||
		notes[0].statusGuide !== frameStatus ||
		contract !== pins[candidate.key.operation] ||
		contractDigest(descriptor) !== contract
	)
		return "Seedance 2.5 Flash requires current evidence for this frame operation.";
	return null;
}

/** Check the final wire independently of the shared builder, including fixed fields and role order. */
export function flashFrameBodyProblem(row: VideoQueueRow, body: unknown, draft: DerivedVideoDraft) {
	const candidate = flashFrameDescriptorFor(row.key);
	if (!candidate) return true;
	const { duration, resolution, generate_audio, watermark, seed } = draft.options;
	return !isDeepStrictEqual(body, {
		model: row.key.model,
		prompt: draft.prompt,
		video_operation: "generate",
		aspect_ratio: "adaptive",
		output_format: "mp4",
		return_last_frame: false,
		disable_nsfw: false,
		duration,
		resolution,
		generate_audio,
		watermark,
		...(seed !== undefined && { seed }),
		image_with_roles: operationRoles[candidate.key.operation].map((role, i) => ({
			role: role === "start" ? "first_frame" : "last_frame",
			url: draft.frames?.[i],
		})),
	});
}
