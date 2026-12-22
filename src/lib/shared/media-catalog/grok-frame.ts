// C1. Only this operation bills one starting image on top of the output-second rate.
const model = "grok-imagine-video-1.5";
const operation = "first-frame-to-video";
export const grokStartKey = {
	provider: "poyo",
	model,
	route: "POST /api/generate/submit",
	operation,
} as const;
export const grokStartRateKey = `${model}:${operation}`;
