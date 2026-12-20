import { isDeepStrictEqual } from "node:util";
import sources from "../../../../../../scripts/media-catalog/sources/toapis-pages.json";
import {
	type QueueKey,
	sameQueueKey,
	type VideoQueueRow,
} from "../../../../shared/media-catalog/queue-row";
import {
	seedance2Ratios,
	seedance2TextSize,
} from "../../../../shared/media-catalog/seedance-2-frames";
import { seedance2TextComposers } from "../../../../shared/media-catalog/toapis-video-rows";
import { type HeldCell, rectangular } from "../../../../shared/video-studio/cells";
import type { DerivedVideoDraft } from "../../../../shared/video-studio/derived-video";
import { countNoteProblem } from "../count-notes";
import { errorGuide } from "../error-guide";
import { seedancePricingGuide } from "../flash-edit";
import inventory from "../video-rows-inventory.json";
import { videoStatusGuide } from "../video-status-guide";
import { extensionFramingGuide } from "./extension-evidence";
import {
	contractDigest,
	frameCatalog,
	frameErrors,
	frameStatus,
	reference,
} from "./frame-evidence";
import { seedance2Generation } from "./seedance-mini";

// BytePlus 2.0 column, 498–568. At 1080p 4:3 and 3:4 use 2,076,672 pixels,
// and 21:9 uses 2,206 × 946. Neither edition qualifies Adaptive by inference.
function heldSizes(model: string) {
	const resolution = model === "seedance-2" ? ["480p", "720p", "1080p", "4k"] : ["480p", "720p"];
	const grid = rectangular({ resolution, aspect_ratio: [...seedance2Ratios, "adaptive"] });
	return grid.offered
		.filter((cell) => !seedance2TextSize(model, cell.resolution, cell.aspect_ratio))
		.map(
			(cell): HeldCell =>
				cell.resolution === "4k" || cell.aspect_ratio !== "adaptive"
					? {
							cell,
							state: "pending",
							envelope: true,
							reason:
								cell.resolution === "4k"
									? "BytePlus lists 4k beyond Gallery limits with 10-bit HEVC"
									: "The BytePlus 1080p size exceeds Gallery limits",
						}
					: {
							cell,
							state: "unknown",
							question: 11,
							reason: "Adaptive has no documented output frame bound",
						},
		);
}

export const seedance2TextCandidates = seedance2TextComposers.map((composer) => {
	const { key } = composer;
	const generation = seedance2Generation(key.model);
	const note = { key, reviewed: "2026-12-19", page: generation.page.sha256 };
	const descriptor = {
		...composer,
		...generation,
		source: `${reference}/videos/seedance-2/generation`,
		catalog: frameCatalog,
		modelList: sources.pages.modelList.sha256,
		pricingGuide: seedancePricingGuide.sha256,
		errorGuide: frameErrors,
		cells: { ...composer.cells, held: heldSizes(key.model) },
		countNote: {
			...note,
			statusGuide: frameStatus,
			lines: [40, 307],
			statusLines: [395, 397, 501],
		},
		framingNote: { ...note, lines: [72, 85, 193, 201], maker: extensionFramingGuide },
		submitObjects: ["generation.task"],
	} as const;
	return { ...descriptor, contract: contractDigest(descriptor) };
}) satisfies VideoQueueRow[];

export const seedance2TextDescriptorFor = (key: QueueKey) =>
	seedance2TextCandidates.find((row) => sameQueueKey(row.key, key));

const pins = {
	"seedance-2": "796091d8dbdf4fa45145880cb63bd1cb52a64f7d105b05b4b14402255ef16a6a",
	"seedance-2-fast": "a5a09fd1312d6afe91e62a5aed9a4f2b2bb24584ae47a1a83da87aae5be53fe2",
};
export function seedance2TextEvidenceProblem(row: VideoQueueRow, statusGuide?: string) {
	const { contract, ...definition } = row;
	const current = seedance2TextDescriptorFor(row.key);
	const guides = inventory.text.filter((entry) => entry.model === row.key.model);
	const page = guides[0];
	return !current ||
		guides.length !== 1 ||
		page.disposition !== "covered" ||
		page.source !== current.source ||
		page.sha256 !== current.page.sha256 ||
		page.accessed !== current.page.accessed ||
		sources.pages.catalog.sha256 !== frameCatalog ||
		sources.pages.modelList.sha256 !== current.modelList ||
		errorGuide.url !== `${reference}/errors.md` ||
		errorGuide.sha256 !== frameErrors ||
		videoStatusGuide.url !== `${reference}/tasks/video-status.md` ||
		videoStatusGuide.sha256 !== frameStatus ||
		seedancePricingGuide.url !== `${reference}/videos/seedance/pricing.md` ||
		seedancePricingGuide.sha256 !== current.pricingGuide ||
		!row.countNote ||
		countNoteProblem(row, statusGuide) ||
		contract !== pins[current.key.model] ||
		contractDigest(definition) !== contract
		? "Seedance 2 requires current evidence for text-to-video."
		: null;
}

export function seedance2TextBodyProblem(body: unknown, draft: DerivedVideoDraft) {
	const { duration, resolution, aspect_ratio, generate_audio, seed, watermark } = draft.options;
	return !isDeepStrictEqual(body, {
		model: draft.model,
		prompt: draft.prompt,
		duration,
		resolution,
		aspect_ratio,
		generate_audio,
		disable_nsfw: false,
		return_last_frame: false,
		...(seed !== undefined && { seed }),
		...(watermark !== undefined && { watermark }),
	});
}
