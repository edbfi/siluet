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
	readonly kling4?: true;
	readonly klingTurbo?: true;
	readonly kling45?: true;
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
	"hailuo-2.3": { tiers: ["768p"], source: "Leonardo" },
	"kling-4.5-preview": { tiers: ["480p"], source: "Poyo.ai", provider: true, kling45: true },
	"kling-o3/standard": { tiers: ["720p"], source: "Runway" },
	"kling-2.1/standard": { tiers: ["720p"], source: "Kie.ai" },
	"kling-3.0-turbo/standard": { tiers: ["720p"], source: "ToAPIs", klingTurbo: true },
	"kling-4.0": { tiers: ["720p"], source: "Kling", kling4: true },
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
	const framing = Object.hasOwn(records, model) ? records[model] : undefined;
	return operation === firstFrameOperation ||
		((framing?.kling4 || framing?.kling45) && operation === "first-and-last-frame-to-video")
		? framing
		: undefined;
}

export function firstFrameShape(
	framing: FirstFrameFraming | undefined,
	tier: string,
): ShapeTier | null {
	if (!framing) return statedShape(tier);
	if (!framing.tiers.includes(tier.toLowerCase())) return null;
	return framing.klingTurbo || framing.happyHorse || framing.kling4 || framing.kling45
		? { ratio: 5 / 2, label: "2:5 and 5:2" }
		: statedShape(tier);
}

export const hailuoFrameNote =
	"Leonardo says Hailuo 2.3 follows the starting image’s aspect ratio. Use an image between 2:5 and 5:2, inclusive. With a 768 px short edge, either extreme reaches Gallery’s 1,920 px limit with no margin. Poyo.ai may deliver different dimensions. Its MP4 example does not guarantee the format.";

export const kling21FrameNote =
	"Kie.ai describes Kling 2.1 Standard as 720p and says the clip follows the starting frame’s shape. Poyo.ai may deliver a different result. Use a starting frame between 3:8 and 8:3, inclusive, for files and links. Kie.ai gives a 960 × 960 example for a square image. If the clip’s shorter side is 720 px, either extreme puts the longer side at Gallery’s 1,920 px limit. Even a fitting frame can produce a clip outside Gallery’s limits.";

export const klingTurboFrameNote =
	"Poyo.ai lists Standard at 720p. ToAPIs describes Kling 3.0 Turbo as following the starting frame’s shape. The actual clip may differ. Siluet accepts local starting frames between 2:5 and 5:2, inclusive. Use the same range for links.";

export function firstFrameBasis(framing: FirstFrameFraming) {
	if (framing.kling4)
		return "Kling says the starting frame sets the video’s aspect ratio, even with an ending frame. Poyo.ai documents the frame order only.";
	const follow = framing.approximate ? "approximately follows" : "follows";
	return `${framing.source} documents that first-frame output ${follow} the image's aspect ratio.`;
}

/** Exact long:short terms for the Happy Horse and Kling frame constraints. */
export function firstFrameShapeLimit(model: string, operation: string, tier: string) {
	const framing = firstFrameFramingFor(model, operation);
	return (framing?.klingTurbo || framing?.happyHorse || framing?.kling4 || framing?.kling45) &&
		framing.tiers.includes(tier.toLowerCase())
		? ([5, 2] as const)
		: undefined;
}
