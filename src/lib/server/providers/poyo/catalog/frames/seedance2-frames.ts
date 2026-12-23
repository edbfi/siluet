import type { FrameBound, InputFollowing, StatedSource } from "./evidence";
import { flashGrid } from "./flash-text";
import { poyoDocsPage, runway } from "./sources";

// BytePlus and Runway describe Auto differently for a starting frame. Every outcome fits
// Gallery at 480p and 720p, so Siluet offers it and Review reports both (decisions,
// "Seedance 2 frame Auto on Poyo.ai").
const picks = "allowing the model to select one based on the first\\-frame image";

/** Runway pads Seedance images outside 2:5 to 5:2 (382–389, 415). */
export const runwayInputs: StatedSource & { sha256: string } = {
	url: "https://docs.dev.runwayml.com/assets/inputs.md",
	accessedAt: "2026-12-22",
	quote:
		"Before generation, the image is padded with black bars to the nearest supported aspect ratio",
	sha256: "515e2629dbbb7a664f044f3d7b1202a014442e680cf35188bc894402b2eb8175",
};

/** The maker (225, 271, 516–564) and the host. */
export const seedance2FrameSources: readonly (StatedSource & { sha256: string })[] = [
	{
		...flashGrid,
		quote: [
			`Supports specifying an available aspect ratio or ${picks}`,
			"the first frame takes precedence and the last frame is automatically cropped to fit.",
			"* **Seedance\\-2.0**: Default `720p`; Options `480p`, `720p`, `1080p`, `4k`",
			"* **Seedance\\-2.0\\-fast**: Default `720p`; Options `480p`, `720p`",
			"* **Seedance\\-2.0\\-mini**: Default `720p`; Options `480p`, `720p`",
		].join("\n"),
	},
	runway(
		"With a first or last frame in `promptImage`, the video keeps the frame's shape and `ratio` only sets the resolution tier, so the delivered size follows the frame.",
	),
	runwayInputs,
];

// The Standard pair keeps its explicit ratios. Only Auto takes the larger of the
// BytePlus grid and a frame at the widest G8 shape, in either orientation.
export const seedance2PairBounds: readonly FrameBound[] = [480, 720].map((height) => ({
	model: "seedance-2",
	operations: ["first-and-last-frame-to-video"],
	ratios: ["auto"],
	tier: `${height}p`,
	edge: 1920,
	area: 1920 * height,
	sources: seedance2FrameSources,
}));

/** Added to the five records in `input-following.ts`. Poyo.ai lists `auto` and never explains it. */
export const seedance2FrameAuto = (model: string) =>
	({
		auto: picks,
		autoSources: [
			...seedance2FrameSources,
			model === "seedance-2-mini"
				? poyoDocsPage(
						"seedance-2-mini",
						"172872bf5e9f9e2e29cd15564f9dc206eddd30b13f39dd507156c110e440b800",
						"* `aspect_ratio` is optional. Supported values are `auto`, `21:9`, `16:9`, `4:3`, `1:1`, `3:4`, `9:16`.",
					)
				: poyoDocsPage(
						"seedance-2",
						"58e89ce6154b85d7b7b161cc950ff0c5c4cbc08c75b46859f1499072686890f7",
						"* `aspect_ratio` is optional. When provided, supported values are `auto`, `21:9`, `16:9`, `4:3`, `1:1`, `3:4`, `9:16`.",
					),
		],
		autoValue: "auto",
		autoTiers: ["480p", "720p"],
	}) satisfies Partial<InputFollowing>;
