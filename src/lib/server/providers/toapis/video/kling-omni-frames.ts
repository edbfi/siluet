import { isDeepStrictEqual } from "node:util";
import type { QueueKey, VideoQueueRow } from "../../../../shared/media-catalog/queue-row";
import { isKlingOmniReference } from "../../../../shared/media-catalog/toapis-kling-omni";
import {
	klingOmniFrames,
	klingOmniReference,
} from "../../../../shared/media-catalog/toapis-video-rows";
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
import { klingContracts } from "./kling";

const base = klingContracts["kling-v3-omni"];
const source = `${reference}/videos/kling-v3-omni/generation`;
const pins: Record<string, string> = {
	"image-reference-to-video": "e568058e41f72f4f2fa82f774a22be7b309522459d2f73c8825beed590fcb2f1",
	"first-frame-to-video": "709d5d08cf52e8ca0609b5e30219f0d5389365010749ab14215c370796a5ea02",
	"first-and-last-frame-to-video":
		"f7190f0f1815491b5a46d5f142b93e0766cfc16e371b41bcedb9a80fcd6c82b9",
};

// Rule 4 carries MP4 alone. The shared response section says "typically"
// generation.task (214), so rule 5 allows either acknowledgement label.
function mediaEvidence(key: QueueKey) {
	const references = isKlingOmniReference(key);
	const reviewed = references ? "2026-12-21" : "2026-12-16";
	const note = { key, page: base.page.sha256, reviewed, statusGuide: frameStatus };
	return {
		...base,
		source,
		catalog: frameCatalog,
		errorGuide: frameErrors,
		submitStatuses: ["", "queued", "in_progress", "completed", "failed"],
		countNote: {
			...note,
			lines: references
				? [11, 50, 148, 162, 200, 214, 243, 318]
				: [13, 50, 148, 158, 200, 214, 318],
			statusLines: [395, 397, 501],
		},
		recoveryNote: { ...note, lines: [54, 214, 218, 318] },
		...(references && {
			mediaNote: { ...note, lines: [41, 42, 50, 94, 98, 148, 154, 158, 162, 194, 200, 253, 333] },
		}),
		framingNote: {
			key,
			page: note.page,
			reviewed,
			lines: references ? [13, 76, 80, 154, 162] : [76, 80, 154, 158],
			quote: "Video aspect ratio.",
		},
		rateKey: null,
	} as const;
}

export const klingOmniFrameCandidates = klingOmniFrames.map((row) => {
	const descriptor = {
		...mediaEvidence(row.key),
		...row,
		frames: row.frames.map(({ role }, index) => ({
			role,
			index,
			wire: "metadata.image_list",
			quote: "For first/end frame semantics, use `first_frame` or `end_frame`.",
		})),
	} as const;
	return { ...descriptor, contract: contractDigest(descriptor) } satisfies VideoQueueRow;
});

// Both tiers show untyped images (243–257, 322–336). Multiple images are
// documented (162), but ToAPIs gives no maximum. Seven is Siluet's cap.
const referenceDescriptor = {
	...mediaEvidence(klingOmniReference.key),
	...klingOmniReference,
	recorded: base.recorded?.map((field) =>
		field.wire === "reference_images" || field.wire === "image_with_roles"
			? { ...field, reason: "alias" as const }
			: field,
	),
	references: {
		...klingOmniReference.references,
		wire: "metadata.image_list",
		documentedMax: null,
		localMax: 0,
	},
} as const;
export const klingOmniReferenceCandidate = {
	...referenceDescriptor,
	contract: contractDigest(referenceDescriptor),
} satisfies VideoQueueRow;

export function klingOmniMediaEvidenceProblem(row: VideoQueueRow, statusGuide?: string) {
	if (
		inventory.text.find((entry) => entry.model === row.key.model)?.accessed !==
			base.page.accessed ||
		frameEvidenceChanged(
			row,
			{
				source,
				page: base.page.sha256,
				record: "10ffd9e6a64306fccc36755734d37bc3324c2bff2128faf33dbf41fbc4c38684",
			},
			pins[row.key.operation],
			statusGuide,
		)
	)
		return isKlingOmniReference(row.key)
			? "Kling v3 Omni references require current evidence."
			: "Kling v3 Omni frames require current evidence.";
	return null;
}

export function klingOmniFrameBodyProblem(
	body: Readonly<Record<string, unknown>>,
	draft: DerivedVideoDraft,
) {
	const image_list = [{ image_url: draft.frames?.[0], type: "first_frame" }];
	if (draft.operation === "first-and-last-frame-to-video")
		image_list.push({ image_url: draft.frames?.[1], type: "end_frame" });
	return imageListBodyProblem(body, draft, image_list);
}

export function klingOmniReferenceBodyProblem(
	body: Readonly<Record<string, unknown>>,
	draft: DerivedVideoDraft,
) {
	if (draft.operation !== "image-reference-to-video" || !draft.references?.length) return true;
	return imageListBodyProblem(
		body,
		draft,
		draft.references.map((image_url) => ({ image_url })),
	);
}

function imageListBodyProblem(
	body: Readonly<Record<string, unknown>>,
	draft: DerivedVideoDraft,
	image_list: { image_url: string | undefined; type?: string }[],
) {
	const {
		duration,
		mode,
		aspect_ratio,
		audio,
		watermark,
		"metadata.negative_prompt": negative,
	} = draft.options;
	return !isDeepStrictEqual(body, {
		model: "kling-v3-omni",
		prompt: draft.prompt,
		duration,
		mode,
		aspect_ratio,
		audio,
		watermark,
		disable_nsfw: false,
		metadata: { image_list, ...(negative !== undefined && { negative_prompt: negative }) },
	});
}
