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
		"first-frame-to-video": "948ca8b146c069b208e3412e975c3738647ee2ab9ac187087673580e922b8153",
		"first-and-last-frame-to-video":
			"89c2b15ae5514d4d40efcc9d89a7c3b9b0503a8d198c69e7e81949bba07c028b",
	},
	"viduq3-turbo": {
		"text-to-video": "42090af2b2ec58b19c7d36534dd471800a9f6ab1a53232dbd39a3ad6ad7c37bb",
		"first-frame-to-video": "810409d60d1fd30d5c84109fb7c14b30cb8b84f618e187750696ecab4a8b4f26",
		"first-and-last-frame-to-video":
			"aeb148cd44cccba8aaabd974190fd0f904133f1c1cbb7c5bc01430adb15ad6ea",
	},
};

// Each pin covers the exact operation, optional paths, domains, omissions,
// mode exclusions and fixed D4 setting. Check mutable source notes again at claim.
export function viduEvidenceProblem(row: VideoQueueRow | undefined, statusGuide?: string) {
	const blocker = "Vidu Q3 requests require current evidence for this operation.";
	if (!row) return blocker;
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
