import { isDeepStrictEqual } from "node:util";
import {
	type QueueKey,
	sameQueueKey,
	type VideoQueueRow,
} from "../../../../shared/media-catalog/queue-row";
import { klingFrameComposers } from "../../../../shared/media-catalog/toapis/video/legacy-kling-frames";
import type { DerivedVideoDraft } from "../../../../shared/video-studio/derived-video";
import { statedShape } from "../../../../shared/video-studio/frame-shape";
import {
	contractDigest,
	frameCatalog,
	frameErrors,
	frameEvidenceChanged,
	frameStatus,
	reference,
} from "./frame-evidence";
import { klingContracts } from "./kling";

const reviewed = "2026-12-14";
// G11b. Each generation page links the status guide and leaves count and container
// unstated. Bind rules 4 and 6 to that ID's own text record, including the criteria
// recorded before submission. The count and framing inferences are per operation.
const klingFramePins = {
	"kling-v2-6": {
		source: `${reference}/videos/kling-2-6/generation`,
		page: "891de742631e9a53fe5945baa08685d60e614da1da486e3e3268fedcd62ee6d5",
		record: "d9c26f36024dabf7e481b104a7053e56ecfdac04bf206b086331f154b069f7d3",
		criteria: "f505a5b27e0aef538b06aebace033a065a89c604ea096f0d052b357c5270dbf0",
		lines: [71, 93, 100, 152],
	},
	"kling-v3": {
		source: `${reference}/videos/kling-v3/generation`,
		page: "ab1fdbf93bf13b8e3e5f048e19b4abaad488c54cacf096173a8791be972e43c7",
		record: "e1032bc21c79a7933cf5d145f679ce574b280eb6acdc46ec8ddfc7eb0cee2e1b",
		criteria: "72dd806dc5df100a29662813ba4a57ba7a0ff92b1c8faf17f0cec84cb42a4f40",
		lines: [72, 94, 101, 102, 204],
	},
	"kling-3.0-turbo": {
		source: `${reference}/videos/kling-3.0-turbo/generation`,
		page: "7087860c5459df4e82605d1fa696faefce8ca04eadfbe34354b5778112599b4b",
		record: "771054b407dac53ed59dcff2c9d48cb5401355afd164da8708769b2b38de3a56",
		criteria: "eba00541c9ee8632dca27da1c0c72d9a240cf87a400260671329b71fd16630e5",
		lines: [50, 54, 78],
	},
} as const;

export const klingFrameCandidates = klingFrameComposers.map((composer) => {
	const { key } = composer;
	const { model } = key;
	const turbo = model === "kling-3.0-turbo";
	const base = klingContracts[model];
	const { page, source, criteria, lines } = klingFramePins[model];
	const descriptor = {
		...base,
		...composer,
		fixed: { disable_nsfw: false, ...(model === "kling-v2-6" && { audio: false }) },
		catalog: frameCatalog,
		errors: frameErrors,
		source,
		criteria,
		page: { ...base.page, accessed: reviewed },
		countNote: { key, reviewed, page, statusGuide: frameStatus },
		followingNote: { key, reviewed, page, lines },
		frames: composer.frames.map(({ role }, index) => ({
			role,
			index,
			wire: "image_with_roles",
			quote: turbo
				? '`image_with_roles` with `role: "first_frame"`'
				: role === "start"
					? "`first_frame`: start frame"
					: "`last_frame`: end frame",
		})),
		recorded: base.recorded?.filter(({ wire }) => wire !== "image_with_roles"),
		rateKey: null,
	} as const;
	return Object.freeze({ ...descriptor, contract: contractDigest(descriptor) });
}) satisfies readonly VideoQueueRow[];

export function klingFrameDescriptorFor(key: QueueKey) {
	return klingFrameCandidates.find((item) => sameQueueKey(item.key, key));
}

// Reviewed independently of the generated projection. Recomputing a changed
// descriptor's digest cannot qualify a new combination of evidence or fields.
const frameContracts: Readonly<Record<string, Readonly<Record<string, string>>>> = {
	"kling-v2-6": {
		"first-frame-to-video": "86eecde172384d5f1f993b5f20e6b458b8bf3dfca6342dede877b21d501adb13",
	},
	"kling-v3": {
		"first-frame-to-video": "e56f5f82ccd7a496144029975158b7b03ed110e5b07e1ea241a8af347ba7f025",
		"first-and-last-frame-to-video":
			"2aafa1a7d8ccad8da55f0accfaddeb01b4678c59b648e7d2a9419923951eb5d6",
	},
	"kling-3.0-turbo": {
		"first-frame-to-video": "833d8768d596071be5462c8cad922ba2f076ba003c7cee1349d9ccd1d05b79bd",
	},
};

export function klingFrameEvidenceProblem(row: VideoQueueRow, statusGuide?: string) {
	const candidate = klingFrameDescriptorFor(row.key);
	if (!candidate) return "No evidence for this frame operation.";
	const { model, operation } = candidate.key;
	if (
		frameEvidenceChanged(
			row,
			klingFramePins[model],
			frameContracts[model]?.[operation],
			statusGuide,
		) ||
		(statedShape("720p")?.ratio ?? 0) < 2.5
	)
		return "Kling frame requests require current evidence for this operation.";
	return null;
}

// Check the final wire independently of the shared emitter. Only the adapter
// may add the reserved business ID.
export function klingFrameBodyProblem(
	row: VideoQueueRow,
	body: Readonly<Record<string, unknown>>,
	draft: DerivedVideoDraft,
) {
	const { model, operation } = row.key;
	const { duration, audio, watermark } = draft.options;
	const [first, last] = draft.frames ?? [];
	const cfg = draft.options["metadata.cfg_scale"];
	const negative = draft.options["metadata.negative_prompt"];
	const metadata = cfg !== undefined || negative !== undefined;
	if (metadata && (model === "kling-3.0-turbo" || !klingFrameDescriptorFor(row.key))) return true;
	if (cfg !== undefined && (typeof cfg !== "number" || !Number.isFinite(cfg) || cfg < 0 || cfg > 1))
		return true;
	if (
		negative !== undefined &&
		(typeof negative !== "string" ||
			!negative ||
			negative.trim() !== negative ||
			!negative.isWellFormed() ||
			[...negative].length > 2500)
	)
		return true;
	return !isDeepStrictEqual(JSON.parse(JSON.stringify(body)), {
		model,
		prompt: draft.prompt,
		duration,
		watermark,
		disable_nsfw: false,
		...(model === "kling-3.0-turbo"
			? { resolution: "720p" }
			: { mode: "std", audio: model === "kling-v2-6" ? false : audio }),
		// JSON serializes either sign of zero as 0. Deep strict equality distinguishes them.
		...(metadata && {
			metadata: {
				...(cfg !== undefined && { cfg_scale: cfg === 0 ? 0 : cfg }),
				...(negative !== undefined && { negative_prompt: negative }),
			},
		}),
		image_with_roles: [
			{ url: first, role: "first_frame" },
			...(operation === "first-and-last-frame-to-video" ? [{ url: last, role: "last_frame" }] : []),
		],
	});
}
