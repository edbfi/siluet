import { isDeepStrictEqual } from "node:util";
import {
	type QueueKey,
	sameQueueKey,
	type VideoComposerRow,
	type VideoQueueRow,
} from "../../../../shared/media-catalog/queue-row";
import { viduFrameComposers } from "../../../../shared/media-catalog/toapis-video-rows";
import { isViduModel, viduMetadataOptions } from "../../../../shared/media-catalog/vidu-frames";
import {
	type DerivedVideoDraft,
	validateDerivedVideoDraft,
} from "../../../../shared/video-studio/derived-video";
import { statedShape } from "../../../../shared/video-studio/frame-shape";
import { containerNoteProblem } from "../container-notes";
import { countNoteProblem, countNotes } from "../count-notes";
import inventory from "../video-rows-inventory.json";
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
			...(base.recorded ?? []).filter(({ wire }) => wire !== "image_urls"),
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
		"text-to-video": "8874788d0ebf0a75ba07f005c36bfe9ab0a4ec141d5beb0a7548cde7f00aa56f",
		"first-frame-to-video": "b72c4d30d780e0f2e6a57625c54b0e815e98d66c1ad81811d56be18309318e22",
		"first-and-last-frame-to-video":
			"be90b715009e17f5ce3f396a950976fd6eb9963e6c1a5f4312f2c1aeabcdcb25",
	},
	"viduq3-turbo": {
		"text-to-video": "42090af2b2ec58b19c7d36534dd471800a9f6ab1a53232dbd39a3ad6ad7c37bb",
		"first-frame-to-video": "3fbcade3c73d78215c522431b0a3febc887e759f659bfe327329f11c36379563",
		"first-and-last-frame-to-video":
			"517495b4f5613e2bc63f7c7b103829fde2dddbe62b010cd77796b6f0fa3f9d4c",
	},
};

// Each pin covers the exact operation, optional paths, domains, omissions,
// mode exclusions and fixed D4 setting. Check mutable source notes again at claim.
export function viduEvidenceProblem(row: VideoQueueRow, statusGuide?: string) {
	const blocker = "Vidu Q3 requests require current evidence for this operation.";
	const { model, operation } = row.key;
	if (!isViduModel(model))
		return row.fields.some(
			({ wire }) => wire === "metadata.movement_amplitude" || wire === "metadata.audio_type",
		)
			? blocker
			: null;
	const candidate = viduFrameDescriptorFor(row.key);
	if (operation !== "text-to-video" && !candidate) return blocker;
	const counts = countNotes.filter((note) => note.model === model);
	if (
		counts.length !== 1 ||
		counts[0].page !== page ||
		counts[0].statusGuide !== frameStatus ||
		inventory.text.find((entry) => entry.model === model)?.accessed !== "2026-12-09" ||
		frameEvidenceChanged(
			row,
			{ source, page, record: records[model] },
			contracts[model][candidate?.key.operation ?? "text-to-video"],
			statusGuide,
		) ||
		candidate?.cells.offered.some(
			({ resolution }) => (statedShape(String(resolution))?.ratio ?? 0) < 2.5,
		)
	)
		return operation === "text-to-video"
			? (countNoteProblem(row, statusGuide) ?? containerNoteProblem(row, statusGuide) ?? blocker)
			: blocker;
	return null;
}

// Check the serialized object independently of the emitter. Both Queue and
// task-free media refusals require the same exact, already-trimmed request.
function readViduBody(row: VideoComposerRow, body: Readonly<Record<string, unknown>>) {
	const { model, prompt, disable_nsfw, image_urls, metadata, ...options } = body;
	if (
		disable_nsfw !== false ||
		!isViduModel(model) ||
		Object.keys(options).some((key) => key.includes("."))
	)
		return null;
	const settings = Object.hasOwn(body, "metadata")
		? viduMetadataOptions(metadata, options.audio)
		: {};
	if (!settings) return null;
	const valid = validateDerivedVideoDraft(row, {
		model,
		prompt,
		operation: row.key.operation,
		options: { ...options, ...settings },
		...(Object.hasOwn(body, "image_urls") && { frames: image_urls }),
	});
	if (
		!valid.ok ||
		valid.draft.prompt !== prompt ||
		!isDeepStrictEqual(valid.draft.frames, image_urls)
	)
		return null;
	return valid.draft;
}

export function viduFrameBodyProblem(
	row: VideoQueueRow,
	body: Readonly<Record<string, unknown>>,
	draft: DerivedVideoDraft,
) {
	return !isDeepStrictEqual(readViduBody(row, body), draft);
}

// A refusal arrives without an operation key. Only one or two links identify a frame request.
export function isViduFrameBody(body: Readonly<Record<string, unknown>>) {
	const { model, image_urls: frames } = body;
	if (!Array.isArray(frames)) return false;
	const row = viduFrameComposers.find(
		(entry) => entry.key.model === model && entry.frames.length === frames.length,
	);
	return !!row && readViduBody(row, body) !== null;
}
