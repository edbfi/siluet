export const miniTextKey = {
	provider: "toapis",
	model: "seedance-2-mini",
	route: "POST /v1/videos/generations",
	operation: "text-to-video",
} as const;

export const miniSeedLimits = { min: -1, max: 4_294_967_295 } as const;
export const miniVideoReferenceLimits = { min: 1, max: 3 } as const;
