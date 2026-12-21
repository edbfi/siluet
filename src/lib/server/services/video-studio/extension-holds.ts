import type { ReviewOnlyRow } from "../../../shared/media-catalog/picker-row";

// See docs/SPEC-video-extension.md for the full admission rules. ToAPIs Muse Video 2 and Seedance 2.6
// stay in scripts/media-catalog/coverage/operations.ts until they qualify for the picker.
const seedance =
	"The total output must exceed the source, which can already reach ToAPIs’ 30-second limit";
const happywan =
	"Siluet cannot check that the requested length exceeds the source when you extend in both directions";
const wan =
	"ToAPIs has not clarified how its extension and reference duration limits work together";
const omni = "ToAPIs does not document the maximum length of the source plus the continuation";

export const extensionHolds: readonly (ReviewOnlyRow & { route: string })[] = (
	[
		["toapis", "seedance-2-5", seedance],
		["toapis", "seedance-2-5-flash", seedance],
		["poyo", "happywan", happywan],
		["poyo", "happywan-prime", happywan],
		["toapis", "happywan", happywan],
		["toapis", "happywan-prime", happywan],
		[
			"poyo",
			"flux-3/extend-video",
			"Poyo.ai has not confirmed the container and contents of the returned file for extension",
		],
		[
			"poyo",
			"muse-video-2",
			"Siluet must verify the source video, price and Save support for the new segment",
		],
		["toapis", "wan3.0-video", wan],
		["toapis", "wan3.0-video-prime", wan],
		["toapis", "gemini-omni-1.1-flash-preview-official", omni],
		["toapis", "gemini-omni-flash-preview-official", omni],
	] as const
).map(([provider, model, reason]) => ({
	provider,
	model,
	reason,
	route: provider === "poyo" ? "POST /api/generate/submit" : "POST /v1/videos/generations",
	media: "video",
	operations: ["video-extension"],
}));
