import { createHash } from "node:crypto";
import { referenceCap } from "../../../../../shared/image-studio/references";
import { canonicalJson } from "../../../../../shared/media-catalog/canonical";
import {
	happyWanImageLimit,
	happyWanInputs,
	isHappyWanReference,
	isPoyoHappyWanPair,
} from "../../../../../shared/media-catalog/poyo-happywan";
import type { VideoQueueRow } from "../../../../../shared/media-catalog/queue-row";
import type { RowSchemas } from "../../../../../shared/media-catalog/schema";
import type { DerivedVideoDraft } from "../../../../../shared/video-studio/derived-video";
import { poyoLayerEvidence } from "../../layer-evidence";

export const happyWanStatus = {
	url: "https://docs.poyo.ai/api-manual/task-management/status.md",
	sha256: "540295769ceee3d41c3b866f45086b10514ade31487a3877d4a7db11766cdcbb",
};

// The status guide is watched once, through the shared Poyo.ai layer evidence.
// A re-pin must also close new claims made against an older generated row.
export function happyWanStatusCurrent() {
	return (
		happyWanStatus.url === poyoLayerEvidence.status.url &&
		happyWanStatus.sha256 === poyoLayerEvidence.status.sha256
	);
}

export const happyWanManual = {
	url: "https://docs.poyo.ai/api-manual/video-series/happywan.md",
	sha256: "f9930c26b9464ffc44cd2faefaa441fc170250d740f7f3060cd2ec8725c848a2",
};
export const happyWanCatalogDigest =
	"047873bdbf987b9389bf57bdc62b45b9c329c1d4c30fc60cbf10cf2daf545936";
export const happyWanMaker = {
	api: "https://www.alibabacloud.com/help/en/model-studio/happywan-video-generation-api-reference",
	guide: "https://www.alibabacloud.com/help/en/model-studio/happywan-guide",
};

// Check the role binding during derivation and again before a new claim.
export function happyWanReferencesMatch(refs: VideoQueueRow["references"], standard: boolean) {
	return (
		refs?.wire === "reference_image_urls" &&
		refs.min === 1 &&
		refs.max === (standard ? happyWanImageLimit : referenceCap) &&
		refs.documentedMax === happyWanImageLimit &&
		"promised" in refs.order &&
		refs.order.promised === true &&
		refs.hint?.template === "Image{n}" &&
		refs.hint.first === 1 &&
		!refs.file &&
		!refs.media
	);
}

// Both schemas also allow video, audio alone and multiple clips. Match the
// serialized roles and their order to the narrower, validated draft.
function mediaMatches(
	row: VideoQueueRow,
	input: Readonly<Record<string, unknown>>,
	draft: DerivedVideoDraft,
) {
	const images = input.reference_image_urls;
	const audio = input.reference_audio_urls;
	if ("reference_video_urls" in input) return false;
	if (draft.separateClosingLink) {
		return (
			isPoyoHappyWanPair(row.key) &&
			draft.frames?.length === 2 &&
			!("reference_image_urls" in input) &&
			!("reference_audio_urls" in input) &&
			Array.isArray(input.image_urls) &&
			input.image_urls.length === 1 &&
			input.image_urls[0] === draft.frames[0] &&
			input.last_frame_url === draft.frames[1]
		);
	}
	if ("last_frame_url" in input) return false;
	if (!row.references) return images === undefined && audio === undefined;
	const standard = isHappyWanReference(row.key);

	return (
		!row.frames &&
		!("image_urls" in input) &&
		happyWanReferencesMatch(row.references, standard) &&
		Array.isArray(images) &&
		images.length >= 1 &&
		images.length <= row.references.max &&
		images.length === draft.references?.length &&
		images.every((url, i) => url === draft.references?.[i]) &&
		(draft.referenceAudio === undefined
			? audio === undefined
			: standard &&
				Array.isArray(audio) &&
				audio.length === 1 &&
				audio[0] === draft.referenceAudio &&
				!images.includes(audio[0]))
	);
}

// Check both complete input schemas, including duration's two branches and default.
// The rule attached to each hash admits only 2–45 s for these generation keys.
export function happyWanGenerationMatches(
	row: VideoQueueRow,
	schemas: RowSchemas,
	input: Readonly<Record<string, unknown>>,
	draft: DerivedVideoDraft,
) {
	return (
		happyWanStatusCurrent() &&
		mediaMatches(row, input, draft) &&
		!row.localFrames &&
		!!row.references === (row.key.operation === "reference-to-video") &&
		row.d4.d4 === "closed-absent" &&
		row.d4.closedBy === "both" &&
		row.save?.seconds === 45 &&
		row.save.basis === "provider" &&
		input.output_format === "mp4" &&
		input.return_last_frame === false &&
		input.reference_task_type ===
			(row.key.operation === "reference-to-video" ? "reference" : "auto") &&
		(["catalog", "rest"] as const).every((source) => {
			const entry = schemas[source];
			return (
				!!entry?.schema &&
				entry.sha256 === happyWanInputs[source] &&
				createHash("sha256").update(canonicalJson(entry.schema)).digest("hex") === entry.sha256
			);
		})
	);
}
