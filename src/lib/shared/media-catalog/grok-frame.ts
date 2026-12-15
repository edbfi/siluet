// C1. Only this operation bills one starting image on top of the output-second rate.
export const grokStartKey = {
	provider: "poyo",
	model: "grok-imagine-video-1.5",
	route: "POST /api/generate/submit",
	operation: "first-frame-to-video",
} as const;
export const grokStartRateKey = `${grokStartKey.model}:${grokStartKey.operation}`;
