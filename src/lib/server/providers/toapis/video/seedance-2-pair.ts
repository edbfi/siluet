import sources from "../../../../../../scripts/media-catalog/sources/toapis-pages.json";
import type { VideoQueueRow } from "../../../../shared/media-catalog/queue-row";
import { seedance2Ratios } from "../../../../shared/media-catalog/seedance-2-frames";
import { errorGuide } from "../error-guide";
import { seedancePricingGuide } from "../flash-edit";
import inventory from "../video-rows-inventory.json";
import { videoStatusGuide } from "../video-status-guide";
import { extensionFramingGuide } from "./extension-evidence";
import { contractDigest, reference } from "./frame-evidence";

// SPEC-happywan-last-frame, Seedance 2 Fast and Mini, 2026-12-23.
// Generation 53–58 and 212–240 permit the switch with text tools. Status 395–419
// names the optional frame. JPEG, dimensions and watermark come from BytePlus 717–729.
export function seedancePairGuides() {
	return [
		{ url: `${reference}/models.md`, sha256: sources.pages.catalog.sha256 },
		{ url: `${reference}/chat/list-models.md`, sha256: sources.pages.modelList.sha256 },
		videoStatusGuide,
		errorGuide,
		seedancePricingGuide,
		extensionFramingGuide,
	].map(({ url, sha256 }) => ({ url, sha256 }));
}

// The single-video check binds the complete descriptor. Freeze it again with
// the pair's extra sources, including guides Mini's single row doesn't carry.
const pins = {
	"seedance-2-fast": "fcd43f820a454abaa25963511baa07e2c332a023703458d681021a8cf8230dee",
	"seedance-2-mini": "079e4770664d2ba0ec21f9817382608ead96e9bb10ba429746e26635a5a0a988",
};
export function isSeedancePairModel(model: string): model is keyof typeof pins {
	return Object.hasOwn(pins, model);
}

// Only single-video Fast requests qualify for Smart and Adaptive.
export function fixedSeedancePair(body: Readonly<Record<string, unknown>>) {
	const { duration, resolution, aspect_ratio } = body;
	return (
		typeof duration === "number" &&
		Number.isInteger(duration) &&
		duration >= 4 &&
		duration <= 15 &&
		(resolution === "480p" || resolution === "720p") &&
		seedance2Ratios.some((ratio) => ratio === aspect_ratio)
	);
}

export function seedancePairDigest(row: VideoQueueRow) {
	const { contract, ...definition } = row;
	const { model } = row.key;
	if (!isSeedancePairModel(model) || contractDigest(definition) !== contract) return null;
	const digest = contractDigest({
		single: contract,
		generation: inventory.text.filter((entry) => entry.model === model),
		guides: seedancePairGuides(),
	});
	return digest === pins[model] ? digest : null;
}
