import type { Cell, HeldCell } from "./cells";
import type { PoyoVideoDescriptor } from "./poyo-video";
import { documentedPrompt } from "./prompt-limit";
import type { SaveLimit } from "./save-profile";

// https://docs.poyo.ai/api-manual/video-series/h3-max.md
// Siluet offers what Poyo.ai documents for text mode: prompts up to 50,000 characters, 5–15 s,
// 480p, 768p and 1080p, and the six fixed ratios. G14a qualifies Poyo.ai's stated 2200 × 942
// widescreen output for 1080p 21:9 text generation. 1080p is an area tier, so 4:3 and 3:4 stay held.
// Frames and image references have their own operations. `adaptive` and `callback_url` stay held.
// Save limit, same page (2026-11-24): "`duration` is an integer from 5 through 15 seconds; the
// default is 5."
const save = { seconds: 15, basis: "provider" } as SaveLimit | null;
const resolutions = ["480p", "768p", "1080p"] as const;
const ratios = ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] as const;
const held = (["4:3", "3:4"] as const).map(
	(ratio): HeldCell => ({
		cell: { aspect_ratio: ratio, resolution: "1080p" },
		state: "unknown",
		reason: `1080p × ${ratio}: 1080p is an area tier: this ratio may come out at 1664×1248, over the area cap`,
		question: 11,
	}),
);
const offered: Cell[] = ratios.flatMap((aspect_ratio) =>
	resolutions
		.map((resolution) => ({ aspect_ratio, resolution }))
		.filter(
			(cell) =>
				!held.some(
					(entry) =>
						entry.cell.aspect_ratio === cell.aspect_ratio &&
						entry.cell.resolution === cell.resolution,
				),
		),
);

export const h3Max = {
	model: "h3-max",
	label: "H3 Max",
	family: "MiniMax / Hailuo",
	operation: "text-to-video",
	// The largest tier, at the preselected 16:9 ratio (G16).
	defaults: { duration: 5, resolution: "1080p", aspect_ratio: "16:9" },
	fields: {
		duration: { kind: "int", min: 5, max: 15 },
		resolution: { kind: "enum", values: resolutions },
		aspect_ratio: { kind: "enum", values: ratios },
	},
	d4Field: "enable_safety_checker",
	disclosures: [
		"Your balance check confirms account access. H3 Max access for this key is unverified.",
		"Poyo may charge a different amount from the public estimate.",
	],
	save,
	rateKey: "h3-max",
	prompt: documentedPrompt(50_000),
	cells: { fields: ["aspect_ratio", "resolution"], offered, held },
} as const satisfies PoyoVideoDescriptor;
