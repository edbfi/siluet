import { isDeepStrictEqual } from "node:util";
import sources from "../../../../../../scripts/media-catalog/sources/toapis-pages.json";
import {
	type QueueKey,
	sameQueueKey,
	type VideoQueueRow,
} from "../../../../shared/media-catalog/queue-row";
import {
	isSeedance2Text,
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

// BytePlus 2.0 column, 504–576. At 1080p 4:3 and 3:4 use 2,076,672 pixels,
// and 21:9 uses 2,206 × 946. Standard keeps Adaptive held at every tier.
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

// Fast text only, 2026-12-23. Generation 60–85 and 289–293 describe one
// Auto choice. Use -1 for the 15 s deposit (line 70, pricing 7–11) and the
// BytePlus 4–15 s bound (592–608). Infer prompt framing from the 2.0
// column (528–542, 551–564, 622). The guide does not guarantee these sizes.
export const fastAdaptiveLimits = {
	"480p": { edge: 992, area: 428_544 },
	"720p": { edge: 1470, area: 927_408 },
} as const;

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
		...(key.model === "seedance-2-fast" && {
			smartDuration: {
				maker: extensionFramingGuide,
				pricing: seedancePricingGuide.sha256,
				maximum: 15,
			},
			adaptiveLimits: fastAdaptiveLimits,
		}),
		submitObjects: ["generation.task"],
	} as const;
	return { ...descriptor, contract: contractDigest(descriptor) };
}) satisfies VideoQueueRow[];

export const seedance2TextDescriptorFor = (key: QueueKey) =>
	seedance2TextCandidates.find((row) => sameQueueKey(row.key, key));

// Flash text only, 2026-12-23. Generation 54–58 and BytePlus 592–620 bound
// Smart to 4–30 seconds. Pricing line 11 governs the deposit and settlement.
export const flashSmartDuration = {
	maker: extensionFramingGuide,
	pricing: seedancePricingGuide.sha256,
};

// Flash generation 60–64, 86–88. Infer prompt selection and limits from
// the same BytePlus guide as Smart (524, 532–542, 551–564, 2.5 column).
// At 720p, 21:9 is widest and 4:3 and 3:4 have the largest area.
export const flashAdaptiveLimits = {
	"480p": { edge: 992, area: 428_544 },
	"720p": { edge: 1470, area: 927_408 },
} as const;

// Generation guides rechecked 2026-12-21. Seedance 2 lines 220–232 and 2.5
// Flash lines 118–122 allow [{type:"web_search"}] on text only. Neither
// specifies a default or a search rate. The entire text descriptor is pinned.
const pins: Readonly<Record<string, string>> = {
	"seedance-2-mini": "954663123a95cc335edd8854fb1a0a5c37742087db542a2de086ab92a7338d39",
	"seedance-2-5-flash": "b78d81f4a20acaf35b5a760ec5d88e7b06e4223664506f9c45981d60db3db0be",
	"seedance-2": "c429be02898e5b7e57cf189ce01dc523c4f854b6a7946a3acd1f867d1589b5a3",
	"seedance-2-fast": "82e9946f671b2c9a69d6590759596ff23a3eefba973f41f7aa4baaf800a570a0",
};
export function isDerivedSeedanceText(key: QueueKey) {
	return (
		key.provider === "toapis" &&
		key.route === "POST /v1/videos/generations" &&
		key.operation === "text-to-video" &&
		Object.hasOwn(pins, key.model)
	);
}

export function seedance2TextEvidenceProblem(row: VideoQueueRow, statusGuide?: string) {
	const { contract, ...definition } = row;
	const current = seedance2TextDescriptorFor(row.key);
	const guides = inventory.text.filter((entry) => entry.model === row.key.model);
	const page = guides[0];
	const slug = row.key.model === "seedance-2-5-flash" ? row.key.model : "seedance-2";
	const countProblem = countNoteProblem(row, statusGuide);
	if (countProblem) return countProblem;
	return !isDerivedSeedanceText(row.key) ||
		videoStatusGuide.url !== `${reference}/tasks/video-status.md` ||
		videoStatusGuide.sha256 !== frameStatus ||
		seedancePricingGuide.url !== `${reference}/videos/seedance/pricing.md` ||
		seedancePricingGuide.sha256 !==
			"cda43173850fc52508115592aef3f716e2a74e49676d0cbc09ee18319691e5cf" ||
		guides.length !== 1 ||
		page.disposition !== "covered" ||
		page.source !== `${reference}/videos/${slug}/generation` ||
		page.sha256 !== row.page?.sha256 ||
		page.accessed !== row.page?.accessed ||
		(isSeedance2Text(row.key) &&
			(!current ||
				sources.pages.catalog.sha256 !== frameCatalog ||
				sources.pages.modelList.sha256 !== current.modelList ||
				errorGuide.url !== `${reference}/errors.md` ||
				errorGuide.sha256 !== frameErrors ||
				seedancePricingGuide.sha256 !== current.pricingGuide ||
				!row.countNote)) ||
		contract !== pins[row.key.model] ||
		contractDigest(definition) !== contract
		? "Seedance requires current evidence for text-to-video."
		: null;
}

export function seedance2TextBodyProblem(body: unknown, draft: DerivedVideoDraft) {
	const { duration, resolution, aspect_ratio, generate_audio, seed, watermark, tools } =
		draft.options;
	return !isDeepStrictEqual(body, {
		model: draft.model,
		prompt: draft.prompt,
		...(draft.model === "seedance-2-5-flash" && { output_format: "mp4" }),
		duration,
		resolution,
		aspect_ratio,
		generate_audio,
		disable_nsfw: false,
		return_last_frame: false,
		...(seed !== undefined && { seed }),
		...(watermark !== undefined && { watermark }),
		...(tools === "web_search" && { tools: [{ type: "web_search" }] }),
	});
}
