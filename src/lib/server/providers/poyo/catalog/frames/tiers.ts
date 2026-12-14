import type { AreaTier, AutoNote, LabelNote } from "./evidence";

/** Text modes whose `auto` is 16:9, quoted from each row's `aspect_ratio` description. */
export const textAutoNotes: readonly AutoNote[] = [
	{
		model: "ltx-2.5-fast",
		quote: "Defaults to 16:9 for text-to-video (where auto also means 16:9)",
	},
	{
		model: "ltx-2.5-pro",
		quote: "Defaults to 16:9 for text-to-video (where auto also means 16:9)",
	},
	{ model: "flux-3-max/text-to-video", quote: "auto uses 16:9 for text input" },
	{ model: "kling-4.0-flash", quote: "In text-to-video, auto is treated as 16:9" },
	{ model: "kling-4.0", quote: "Text defaults to 16:9 and treats auto as 16:9" },
];

/**
 * H3 Max's 1080p has 1920×1080's area at 21:9 (2200 × 942), and MAGI-2's at 21:9 (2182 × 950), so
 * 4:3 and 3:4 may exceed it.
 */
export const areaTiers: readonly AreaTier[] = [
	// MAGI-2's 1:1 at 1080p's area comes out around 1440 × 1440, exactly at the 2,073,600 px cap,
	// so it stays offered, as H3 Max's does. A frame rounded up past the cap fails D6 at Save rather
	// than being charged at another tier's price.
	{
		model: "magi-2",
		tier: "1080p",
		ratios: ["4:3", "3:4"],
		reason:
			"1080p is an area tier: 21:9 comes out at 2182×950, so this ratio may exceed the area cap",
	},
	{
		model: "h3-max",
		tier: "1080p",
		ratios: ["4:3", "3:4"],
		reason: "1080p is an area tier: this ratio may come out at 1664×1248, over the area cap",
	},
	// Alibaba Cloud states no reference-mode pixel size. Runware's Wan 3.0 table, for calls that set
	// width and height, lists 1648×1248 at 1080p ~4:3 (https://runware.ai/docs/models/alibaba-wan3-0,
	// read 2026-12-08), within 1% of the area cap, and reference mode recommends `adaptive`: were an
	// explicit ratio not heeded, 1080p could come out at 21:9, about 2520 px wide. A pinned source
	// stating reference mode's 1080p frames within D6, or an owner-approved paid check, reopens them.
	...["wan3.0-reference-to-video", "wan3.0-prime-reference-to-video"].map(
		(model): AreaTier => ({
			model,
			tier: "1080p",
			ratios: ["16:9", "4:3", "1:1", "3:4", "9:16"],
			reason:
				"no source states reference mode's 1080p frame; held until one does or a paid check measures it",
		}),
	),
];

/** Turbo's pages say plain "1080p", read by its label: H3 Max's stated frame is not Turbo's. */
export const labelNotes: readonly LabelNote[] = [
	{
		model: "h3-max-turbo",
		tier: "1080p",
		url: "https://poyo.ai/models/minimax-h3-max-turbo",
		accessedAt: "2026-11-28",
		quote: "1080p (latent upscaled refinement)",
	},
];

/** Cells whose documented codec D6 refuses, whatever their frame. */
export const codecCells: readonly { model: string; field: string; values: readonly string[] }[] = [
	{ model: "seedance-2.5", field: "resolution", values: ["1080p", "4k"] },
	{ model: "seedance-2", field: "resolution", values: ["4k"] },
	{ model: "kling-4.0", field: "dynamic_range", values: ["hdr"] },
];
export const codecReason = "D6 codec: 10-bit HEVC or HDR";
