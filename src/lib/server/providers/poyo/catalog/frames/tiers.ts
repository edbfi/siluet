import type { AutoNote, LabelNote } from "./evidence";
import { standard26 } from "./seedance26";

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
	{ model: standard26, field: "resolution", values: ["1080p", "4k"] },
	{ model: "seedance-2", field: "resolution", values: ["4k"] },
	{ model: "kling-4.0", field: "dynamic_range", values: ["hdr"] },
];
export const codecReason = "D6 codec: 10-bit HEVC or HDR";
