import { isDeepStrictEqual } from "node:util";
import {
	type QueueKey,
	sameQueueKey,
	type VideoQueueRow,
} from "../../../../shared/media-catalog/queue-row";
import { viduFrameComposers } from "../../../../shared/media-catalog/toapis-video-rows";
import {
	type DerivedVideoDraft,
	validateDerivedVideoDraft,
} from "../../../../shared/video-studio/derived-video";
import { statedShape } from "../../../../shared/video-studio/frame-shape";
import {
	contractDigest,
	frameCatalog,
	frameErrors,
	frameEvidenceChanged,
	frameStatus,
	reference,
} from "./frame-evidence";
import { viduContracts } from "./vidu-q3";

const reviewed = "2026-12-14";
const source = `${reference}/videos/viduq3/generation`;
const page = "4580b5cbd9c40eeadccda06936813a4dbc104f6cdfc552dcdce33cdd22f443cb";
const records = {
	"viduq3-pro": "dfbc3cfcc3d03c9dc49a86ab5021f9a96ae57ad90ff0ccdfac6f1a5f5a3acf0d",
	"viduq3-turbo": "e0b0a454448eeb919a52ef0f06435e786390314db53238533d61c700551877e6",
};

// G11b. Storyboards and scene switches describe one clip. The guide links
// task status but gives no request lookup. Neither image example resolves
// precedence between the requested ratio and an input's shape.
export const viduFrameCandidates = viduFrameComposers.map((composer) => {
	const { key } = composer;
	const base = viduContracts[key.model];
	const evidence = { key, reviewed, page, statusGuide: frameStatus };
	const descriptor = {
		...base,
		...composer,
		catalog: frameCatalog,
		errors: frameErrors,
		source,
		page: { ...base.page, accessed: reviewed },
		countNote: { ...evidence, lines: [13, 14, 39, 40, 86, 87, 397, 501] },
		recoveryNote: { ...evidence, lines: [193, 199, 293, 337, 347] },
		framingNote: { key, reviewed, page, lines: [70, 76, 78, 179, 180, 228, 246, 249] },
		frames: composer.frames.map(({ role }, index) => ({
			role,
			index,
			wire: "image_urls",
			quote:
				key.operation === "first-frame-to-video"
					? "1 image: image-to-video, image as first frame"
					: "2 images: first-last frame",
		})),
		recorded: [
			...(base.recorded ?? [])
				.filter(({ wire }) => wire !== "image_urls")
				.map((field) => (field.wire === "metadata" ? { ...field, line: 107 } : field)),
			...["reference_images", "images", "image"].map((wire) => ({
				wire,
				type: "string[]" as const,
				reason: "alias" as const,
				line: 82,
				quote:
					"Reference image URL array (compatible aliases: `reference_images`, `images`, `image`).",
				maxItems: 2,
				cap: { line: key.model === "viduq3-pro" ? 179 : 180, quote: "Optional, up to 2 images" },
			})),
		],
		rateKey: null,
	} as const;
	return Object.freeze({ ...descriptor, contract: contractDigest(descriptor) });
}) satisfies readonly VideoQueueRow[];

export function viduFrameDescriptorFor(key: QueueKey) {
	return viduFrameCandidates.find((row) => sameQueueKey(key, row.key));
}

const contracts = {
	"viduq3-pro": {
		"first-frame-to-video": "8974233e02f2e772ddbef16c2b549c23ff75cf92a4d5a9eba19d90582aaa334a",
		"first-and-last-frame-to-video":
			"17d4cbe65d7703eba00f6e46653d29916906e5a4a354f6695bb79279ae19238d",
	},
	"viduq3-turbo": {
		"first-frame-to-video": "1c986f587412f5f46cad370a394d9c0eca4562090703cf2540491abff0b67d62",
		"first-and-last-frame-to-video":
			"74442d624cee257ec739bde5515ad48122cd86266122088f90d44e69219b4320",
	},
};

export function viduFrameEvidenceProblem(row: VideoQueueRow, statusGuide?: string) {
	const candidate = viduFrameDescriptorFor(row.key);
	if (!candidate) return "No evidence for this frame operation.";
	const { model, operation } = candidate.key;
	if (
		frameEvidenceChanged(
			row,
			{ source, page, record: records[model] },
			contracts[model][operation],
			statusGuide,
		) ||
		candidate.cells.offered.some(
			({ resolution }) => (statedShape(String(resolution))?.ratio ?? 0) < 2.5,
		)
	)
		return "Vidu Q3 frame requests require current evidence for this operation.";
	return null;
}

export function viduFrameBodyProblem(
	row: VideoQueueRow,
	body: Readonly<Record<string, unknown>>,
	draft: DerivedVideoDraft,
) {
	return !isDeepStrictEqual(body, {
		model: row.key.model,
		prompt: draft.prompt,
		...draft.options,
		disable_nsfw: false,
		image_urls: draft.frames,
	});
}

// Task-free asset refusals must distinguish an exact frame
// request from text and malformed payloads, even without an operation key.
export function isViduFrameBody(body: Readonly<Record<string, unknown>>) {
	const { model, prompt, image_urls: frames, disable_nsfw, ...options } = body;
	if (disable_nsfw !== false || !Array.isArray(frames)) return false;
	const row = viduFrameComposers.find(
		(entry) => entry.key.model === model && entry.frames.length === frames.length,
	);
	if (!row) return false;
	const valid = validateDerivedVideoDraft(row, {
		model,
		prompt,
		frames,
		options,
		operation: row.key.operation,
	});
	return (
		valid.ok &&
		valid.draft.prompt === prompt &&
		valid.draft.frames?.every((url, i) => url === frames[i]) === true
	);
}
