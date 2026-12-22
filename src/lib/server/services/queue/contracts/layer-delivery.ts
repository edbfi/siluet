import { isDeepStrictEqual } from "node:util";
import { poyoLayerKey } from "../../../../shared/gallery/positioned-layers";
import type { ImageTemplate } from "../../../../shared/image-studio/derived-request";
import { queueRevision } from "../../../../shared/media-catalog/image-queue";
import type { CaptureBudget } from "../../gallery/capture";
import type { DerivedLiveRequest } from "../derived";
import { positionedContract } from "../positioned-contract";
import {
	earlierRevisions,
	MiB,
	originalDelivery,
	qualifiedBudget,
	qualifiedRevision,
} from "./original-delivery";

// The row binds the schemas, price basis and provider guide, upload and status evidence.
// Keep this reading independent of future catalog pins for jobs already issued.
const rowDigest = "0e74c3d2f1bd9639a343436ba7bb5e7c06fbad23d3c8a9758b019521086ea7c3";
const evidence = "a33cd3323d75f4d781daae6d35b77041d14639a136b08c46160ee9a440acf331";
export const earlierLayerPins = Object.freeze([
	Object.freeze({
		revision: earlierRevisions[0],
		rowDigest: "745fc8d520a9aaede0b9a700e1e42a9073a0ea4e0c1ab0a956a9269ceae3c601",
		evidence: "50803a86cbcabf206583cae0027f5385d617351971cfbbcc0ba4364de5a12a6c",
	}),
	Object.freeze({
		revision: earlierRevisions[1],
		rowDigest: "501d8b827df3a811478bee2eefe546caa6d2f4beabb054cb1815dc3a1ac72ab3",
		evidence: "6d6b3d3653cb6999d86cba47bbf51b2a2cb3e001871958ee41b4b1afc3bbddae",
	}),
	Object.freeze({
		revision: earlierRevisions[2],
		rowDigest: "032604dacf06329b3b36008dd743246171d8561801841a3abdec943ec1eb00e5",
		evidence: "7ee7dba69c52100ba98339d55b54286c64c52f17257b9b35fc402ff7e4eedfed",
	}),
]);
const settings = {
	resolution: "2K",
	max_images: 3,
	output_format: "png",
	text_recognition: true,
	enable_safety_checker: false,
} as const;

export function layerDeliveryContract(
	live: DerivedLiveRequest,
	request: ImageTemplate,
	limits: CaptureBudget,
) {
	if (
		!isDeepStrictEqual(live.key, poyoLayerKey) ||
		live.count !== 1 ||
		live.retryLimit !== 0 ||
		queueRevision !== qualifiedRevision ||
		live.row?.contract !== rowDigest ||
		!qualifiedBudget(limits)
	)
		return;
	const [source] = live.draft.references ?? [];
	if (
		source?.kind !== "url" ||
		!isDeepStrictEqual(request, {
			method: "POST",
			url: "https://api.poyo.ai/api/generate/submit",
			body: { model: poyoLayerKey.model, input: { ...settings, image_urls: [source.url] } },
		})
	)
		return;
	const profile = positionedContract(3, "image/png", true);
	if (profile.rowDigest !== rowDigest || profile.evidence !== evidence) return;
	return qualifiedLayers();
}

export function qualifiedLayers() {
	const profile = positionedContract(3, "image/png", true);
	const { bytes, pixels, edge } = profile.save.limits;
	return {
		...profile,
		rowDigest,
		evidence,
		revision: qualifiedRevision,
		delivery: originalDelivery(
			"positioned-original-v1",
			settings,
			{ bytes, pixels, edge },
			"PNG files including the base image and any transparent layers",
			`complete composition. Allow up to ${(settings.max_images * bytes) / MiB} MiB plus ${profile.save.limits.metadataBytes / 1024} KiB for the Gallery copy. Each image must fit ${bytes / MiB} MiB, ${pixels / 1_000_000} megapixels and ${edge.toLocaleString("en-US")} pixels per edge. An incomplete result stays in Jobs as individual files`,
			{ maximum: settings.max_images },
		),
	};
}
