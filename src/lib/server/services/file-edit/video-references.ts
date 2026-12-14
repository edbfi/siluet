// G8d combines the pinned H3 Max reference URL contract with the Poyo stream upload contract.
// https://docs.poyo.ai/api-manual/video-series/h3-max.md
// SHA-256 eeb89cf4bd940e772cd1f6286d34d9028eb5f79f88e47ccd905d2b3d4193b646
// https://docs.poyo.ai/api-manual/file-series/upload-stream.md
// SHA-256 a451ed0045ffc5ab3ebedb8a17bdfdab7498a9484cfc54a0bd0ca36d9da52363
import {
	filePlaceholder,
	retryStatement,
	slotPlaceholder,
} from "../../../shared/image-studio/file-edit";
import { parseReferenceUrl } from "../../../shared/image-studio/references";
import { modelLabel } from "../../../shared/media-catalog/model-name";
import { type RowSchemas, validateBody } from "../../../shared/media-catalog/schema";
import { isJpegOrPng, parseStageDescriptor } from "../../../shared/media-staging/descriptor";
import {
	h3CombinedMediaMessage,
	h3LocalReferenceKey,
	h3ReferenceLimit,
} from "../../../shared/video-studio/h3-local-references";
import { hiddenReference, poyoReferenceLabel } from "../../../shared/video-studio/poyo-references";
import type { PoyoVideoBody } from "../../../shared/video-studio/poyo-video";
import { isRecord } from "../../providers/connection-check";
import { reviewedRules } from "../../providers/poyo/catalog/rules";
import { videoDispositions } from "../../providers/poyo/catalog/video/dispositions";
import { poyoVideoSubmitUrl } from "../../providers/poyo/video";
import type { StageMode } from "../media-staging/stages";
import {
	type DerivedVideoRequest,
	parseDerivedVideoRequest,
	redacted,
} from "../queue/derived-video";
import type { FileDispatch, OrderedReference } from "./request";
import {
	frameHandles,
	frameUploads,
	sharedFrames,
	type VideoReferenceFileRequest,
} from "./video-frames";

const placeholderHost = new URL(filePlaceholder).hostname;
const combinedMedia = { error: "combined-media", reason: h3CombinedMediaMessage } as const;
const otherMedia = ["image_urls", "reference_video_urls", "reference_audio_urls", "frames"];

export function parseVideoReferenceFiles(
	value: Record<string, unknown>,
	action: "review" | "submit",
): VideoReferenceFileRequest | typeof combinedMedia | null {
	const { draft, acceptTerms, ...request } = value;
	if (!isRecord(draft)) return null;
	if (
		otherMedia.some(
			(wire) =>
				Object.hasOwn(value, wire) ||
				Object.hasOwn(draft, wire) ||
				(isRecord(draft.options) && Object.hasOwn(draft.options, wire)),
		)
	)
		return combinedMedia;
	if (Object.hasOwn(value, "acceptTerms") && (action !== "submit" || acceptTerms !== true))
		return null;
	if (
		!Array.isArray(draft.references) ||
		draft.references.length < 1 ||
		draft.references.length > h3ReferenceLimit
	)
		return null;
	const slots: OrderedReference[] = [];
	for (const reference of draft.references as unknown[]) {
		if (typeof reference === "string") {
			const link = parseReferenceUrl(reference);
			if (!link || link.hostname.replace(/\.$/, "") === placeholderHost) return null;
			slots.push({ kind: "url", url: link.url });
		} else if (
			isRecord(reference) &&
			reference.kind === "file" &&
			Object.keys(reference).length === 2
		) {
			const stage = parseStageDescriptor(reference.stage);
			// H3 Max takes local JPEG or PNG only, as G8c's frames do.
			if (!stage || !isJpegOrPng(stage.mime)) return null;
			slots.push({ kind: "file", stage });
		} else return null;
	}
	const files = slots.flatMap((slot, index) =>
		slot.kind === "file" ? [{ position: index + 1, stage: slot.stage }] : [],
	);
	if (!files.length) return null;
	const shaped = parseDerivedVideoRequest(
		{ ...request, draft: { ...draft, references: referenceTemplate(slots) } },
		action,
	);
	const handles = frameHandles(files);
	if (!shaped || !handles) return null;
	return {
		derivedVideoFile: true,
		referenceFiles: true,
		key: h3LocalReferenceKey,
		draft: {
			model: shaped.draft.model,
			operation: h3LocalReferenceKey.operation,
			prompt: shaped.draft.prompt,
			options: shaped.draft.options,
			references: slots.map((slot) => (slot.kind === "url" ? slot.url : { kind: "file" })),
		},
		slots,
		files,
		handles,
		uploads: frameUploads(files, handles),
		input: { provider: "poyo", model: h3LocalReferenceKey.model },
		acceptUnknown: shaped.acceptUnknown,
		...(acceptTerms === true && { acceptTerms: true as const }),
		acknowledgeD4: shaped.acknowledgeD4,
		token: shaped.token,
	};
}

const referenceTemplate = (slots: readonly OrderedReference[]) =>
	slots.map((slot, index) => (slot.kind === "url" ? slot.url : slotPlaceholder(index + 1)));

export function referencePlaceholderRequest(live: VideoReferenceFileRequest): DerivedVideoRequest {
	return {
		derivedVideo: true,
		key: live.key,
		draft: { ...live.draft, references: referenceTemplate(live.slots) },
		acceptUnknown: live.acceptUnknown,
		acknowledgeD4: live.acknowledgeD4,
		token: live.token,
	};
}

const uploadPlaceholder = (position: number) => `[${poyoReferenceLabel(position)} upload]`;

export function referenceFilePreview(body: PoyoVideoBody, live: VideoReferenceFileRequest) {
	const preview = redacted(body);
	return {
		...preview,
		input: {
			...preview.input,
			reference_image_urls: live.slots.map((slot, index) =>
				slot.kind === "file" ? uploadPlaceholder(index + 1) : hiddenReference(index + 1),
			),
		},
	};
}

export function referenceFileLabels(
	live: VideoReferenceFileRequest,
	modes: readonly Pick<StageMode, "rotated">[],
) {
	const shared = sharedFrames(live);
	return live.slots.map((slot, index) => {
		const position = index + 1;
		const label = poyoReferenceLabel(position);
		if (slot.kind === "url") return `${label} · ${new URL(slot.url).hostname}`;
		const from = shared[String(position)];
		const state =
			slot.stage.transform === "original"
				? "Not cleaned"
				: slot.stage.transform === "reencoded-rotation"
					? "Cleaned and re-encoded for rotation"
					: "Cleaned";
		const mode = modes[live.handles.findIndex(({ positions }) => positions.includes(position))];
		const rotation =
			slot.stage.transform === "original" && mode?.rotated ? " · declares a rotation" : "";
		return `${label} · ${state}${rotation}${from === undefined ? "" : ` · same upload as reference image ${from}`}`;
	});
}

export function referenceFileDisclosure(
	live: VideoReferenceFileRequest,
	modes: readonly Pick<StageMode, "rotated">[],
	batch = false,
) {
	return [
		batch
			? `Queue reuses hosted copies and uploads only approved new or replacement files in reference order. It sends one video request with ${live.uploads.length} distinct hosted ${live.uploads.length === 1 ? "copy" : "copies"} and any links you entered.`
			: `Queue uploads ${live.uploads.length} distinct local ${live.uploads.length === 1 ? "file" : "files"} to Poyo.ai in reference order, then sends one video request with the hosted URLs and any links you entered.`,
		// G8d's operation is not a released one: the model's own label names it.
		retryStatement("poyo", modelLabel({ ...live.key, operation: null }) ?? "video"),
		"Poyo.ai allows ten uploads per account in 60 seconds. Other activity can delay a transfer after earlier files have uploaded.",
		live.files.some(({ stage }) => stage.transform === "original")
			? "Cleaning is off in Settings. Siluet sends original files with any location, camera, authorship and AI-source metadata. Poyo.ai does not document how it handles declared rotation."
			: "Siluet sends cleaned copies. Cleaning removes recognized EXIF, XMP, IPTC and Content Credentials. ICC profile metadata and visible watermarks can remain.",
		...(live.files.some(({ stage }) => stage.transform === "reencoded-rotation")
			? [
					"Siluet applies camera orientation to the pixels and saves the rotated JPEG at quality 95, which can soften detail.",
				]
			: []),
		batch
			? "Idle staged copies expire after 15 minutes. A transfer keeps its copy until it finishes."
			: "Idle staged copies expire after 15 minutes. Siluet releases them when the transfers end.",
		...referenceFileLabels(live, modes).filter((_, index) => live.slots[index].kind === "file"),
	];
}

export function referenceFileSend(
	live: VideoReferenceFileRequest,
	schemas: RowSchemas,
	body: PoyoVideoBody,
): FileDispatch {
	const target = {
		model: live.key.model,
		operation: live.key.operation,
		dispositions: videoDispositions,
	};
	const fill = (urls: readonly string[]): PoyoVideoBody => ({
		...body,
		input: { ...body.input, reference_image_urls: [...urls] },
	});
	const valid = (filled: PoyoVideoBody) =>
		!validateBody(schemas, filled.input, reviewedRules, target).length;
	return {
		input: live.input,
		slots: live.slots,
		files: live.files,
		uploads: live.uploads,
		video: true,
		referenceFiles: true,
		build: (urls) => {
			const filled = fill(urls);
			return valid(filled) ? { url: poyoVideoSubmitUrl, body: filled } : null;
		},
		accepts: (position, url) =>
			valid(
				fill(
					referenceTemplate(live.slots).map((current, index) =>
						index + 1 === position ? url : current,
					),
				),
			),
		validateTemplate: () => valid(body),
		positionOfHandle: (handle) => live.handles[handle]?.positions[0],
	};
}
