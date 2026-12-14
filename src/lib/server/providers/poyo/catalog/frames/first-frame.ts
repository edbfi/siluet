// C1 first-frame verdicts for the Poyo.ai operation that omits its ratio wire.
// The schema and documentation bindings are checked in scripts/media-catalog/first-frame-evidence.ts.
import { type ShapeTier, statedShape } from "../../../../../shared/video-studio/frame-shape";

export const firstFrameOperation = "first-frame-to-video";

export type FirstFrameFraming = {
	readonly tiers: readonly string[];
	readonly source?: string;
	readonly approximate?: true;
	readonly provider?: true;
	readonly happyHorse?: true;
	readonly hold?: string;
};

const happyHorse: FirstFrameFraming = {
	tiers: ["720p"],
	source: "Alibaba Cloud",
	approximate: true,
	happyHorse: true,
};

export type FirstFrameRecords = Readonly<Record<string, FirstFrameFraming>>;

export const firstFrameFraming: FirstFrameRecords = {
	"grok-imagine-video-1.5": { tiers: ["480p", "720p"], source: "xAI" },
	"happy-horse": happyHorse,
	"happy-horse-1.1": happyHorse,
	"wan2.2-image-to-video-fast": {
		tiers: [],
		hold: "Poyo.ai has yet to bind Wan 2.2 Fast to Flash for first-frame generation",
	},
	"wan2.5-image-to-video": {
		tiers: ["480p", "720p"],
		source: "Alibaba Cloud",
		approximate: true,
	},
	"wan2.6-image-to-video": {
		tiers: [],
		hold: "Poyo.ai has yet to confirm Wan 2.6’s 720p first-frame ceiling",
	},
	"vidu-q4": { tiers: ["540p", "720p"], source: "Poyo.ai", provider: true },
	"seedance-1.0-pro": {
		tiers: [],
		hold: "Seedance 1.0 Pro’s omitted-ratio default for the first frame is unconfirmed",
	},
};

export function firstFrameFramingFor(
	model: string,
	operation: string,
	records = firstFrameFraming,
) {
	return operation === firstFrameOperation && Object.hasOwn(records, model)
		? records[model]
		: undefined;
}

export function firstFrameShape(
	framing: FirstFrameFraming | undefined,
	tier: string,
): ShapeTier | null {
	if (!framing) return statedShape(tier);
	if (!framing.tiers.includes(tier.toLowerCase())) return null;
	return framing.happyHorse ? { ratio: 5 / 2, label: "2:5 and 5:2" } : statedShape(tier);
}

export function firstFrameBasis(framing: FirstFrameFraming) {
	const follow = framing.approximate ? "approximately follows" : "follows";
	return `${framing.source} documents that first-frame output ${follow} the image's aspect ratio.`;
}

/** Exact long:short terms of the extra Happy Horse input constraint. */
export function firstFrameShapeLimit(model: string, operation: string, tier: string) {
	const framing = firstFrameFramingFor(model, operation);
	return framing?.happyHorse && framing.tiers.includes(tier.toLowerCase())
		? ([5, 2] as const)
		: undefined;
}
