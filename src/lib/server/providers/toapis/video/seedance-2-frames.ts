import { isDeepStrictEqual } from "node:util";
import { operationRoles } from "../../../../shared/media-catalog/frame-roles";
import {
	type QueueKey,
	sameQueueKey,
	type VideoQueueRow,
} from "../../../../shared/media-catalog/queue-row";
import { seedance2FrameComposers } from "../../../../shared/media-catalog/toapis-video-rows";
import type { DerivedVideoDraft } from "../../../../shared/video-studio/derived-video";
import { countNoteProblem } from "../count-notes";
import inventory from "../video-rows-inventory.json";
import { contractDigest, frameStatus, reference } from "./frame-evidence";
import { seedance2FrameFields, seedance2Generation } from "./seedance-mini";

const source = `${reference}/videos/seedance-2/generation`;
const page = "8159090d1eb1c2edf73506cc587f07d01f020eb92e625ab928a6c98d8b916950";
const reviewed = "2026-12-15";

// The shared page guarantees one output for Mini alone. These four decisions
// require a single actual clip before delivery. The text rows stay on hold.
export const seedance2FrameCandidates = seedance2FrameComposers.map((composer) => {
	const { key } = composer;
	const descriptor = {
		...composer,
		...seedance2Generation(key.model),
		...seedance2FrameFields(composer),
		source,
		countNote: {
			key,
			reviewed,
			page,
			statusGuide: frameStatus,
			lines: [40, 307],
			statusLines: [395, 397, 501],
		},
		framingNote: { key, reviewed, page, lines: [72, 85, 116, 200, 201, 373, 390] },
	} as const;
	return Object.freeze({ ...descriptor, contract: contractDigest(descriptor) });
}) satisfies readonly VideoQueueRow[];

export const seedance2FrameDescriptorFor = (key: QueueKey) =>
	seedance2FrameCandidates.find((candidate) => sameQueueKey(key, candidate.key));

const pins = {
	"seedance-2": {
		"first-frame-to-video": "f9588ecc30046a721dfecb7ff52bd0931f4d4a403e0e9ce5ebd1da5a3ec8f1e5",
		"first-and-last-frame-to-video":
			"1f005efcf42abaa5e3ccfc504085f03128851d6ac175a1341b5a054fd24dcc32",
	},
	"seedance-2-fast": {
		"first-frame-to-video": "a37ee03f8a56692adacafefd9c5801991e7549ed463ade576b805bf4665bb01c",
		"first-and-last-frame-to-video":
			"a03e859a0c76c9bdb98d034edb4807f044740d9b0d91d73b44889032c055bda9",
	},
};

export function seedance2FrameEvidenceProblem(row: VideoQueueRow, statusGuide?: string) {
	const { contract, ...descriptor } = row;
	const candidate = seedance2FrameDescriptorFor(row.key);
	const guides = inventory.text.filter((entry) => entry.model === row.key.model);
	if (
		!candidate ||
		!row.countNote ||
		countNoteProblem(row, statusGuide) ||
		guides.length !== 1 ||
		guides[0].source !== source ||
		guides[0].sha256 !== page ||
		contract !== pins[candidate.key.model][candidate.key.operation] ||
		contractDigest(descriptor) !== contract
	)
		return "Seedance 2 requires current evidence for this frame operation.";
	return null;
}

export function seedance2FrameBodyProblem(
	row: VideoQueueRow,
	body: unknown,
	draft: DerivedVideoDraft,
) {
	const candidate = seedance2FrameDescriptorFor(row.key);
	if (!candidate) return true;
	const { duration, resolution, aspect_ratio, generate_audio, seed, watermark } = draft.options;
	return !isDeepStrictEqual(body, {
		model: row.key.model,
		prompt: draft.prompt,
		duration,
		resolution,
		aspect_ratio,
		generate_audio,
		disable_nsfw: false,
		return_last_frame: false,
		...(seed !== undefined && { seed }),
		...(watermark !== undefined && { watermark }),
		image_with_roles: operationRoles[candidate.key.operation].map((role, i) => ({
			role: role === "start" ? "first_frame" : "last_frame",
			url: draft.frames?.[i],
		})),
	});
}
