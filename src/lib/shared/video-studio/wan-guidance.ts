// G8e is one public clip on these two reference keys. The same keys still take G8b image lists.
export const wanGuidanceModel = "wan3.0-reference-to-video";
export const wanPrimeGuidanceModel = "wan3.0-prime-reference-to-video";
export const wanGuidance = (key: {
	provider?: unknown;
	route?: unknown;
	model?: unknown;
	operation?: unknown;
}): key is {
	provider: "poyo";
	route: "POST /api/generate/submit";
	operation: "reference-to-video";
	model: typeof wanGuidanceModel | typeof wanPrimeGuidanceModel;
} =>
	key.provider === "poyo" &&
	key.route === "POST /api/generate/submit" &&
	key.operation === "reference-to-video" &&
	(key.model === wanGuidanceModel || key.model === wanPrimeGuidanceModel);

export const wanIntentWarning =
	"For guidance, describe the motion you want from Video1. Words like “remove”, “replace” or “change to” can request an edit. “Extend” or “continue” can request an extension. Poyo.ai interprets your prompt and may return a different result.";
export const wanClipLimits =
	"Public MP4 or MOV, 1–15 seconds at 16 fps or more. Siluet cannot check the clip. Source and output together may be up to 30 seconds, so output is limited to 15 seconds.";
