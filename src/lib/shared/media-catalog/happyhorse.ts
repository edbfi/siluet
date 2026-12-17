// Keep the exact key available to stored jobs independently of the current Queue projection.
export const happyHorseReferenceKey = {
	provider: "toapis",
	model: "happyhorse-1.1",
	route: "POST /v1/videos/generations",
	operation: "image-reference-to-video",
} as const;

export const happyHorseFrameKey = {
	...happyHorseReferenceKey,
	operation: "first-frame-to-video",
} as const;

type Selection = Partial<Record<keyof typeof happyHorseReferenceKey, unknown>> | null | undefined;
function matches(key: Selection, operation: string) {
	return (
		key?.provider === happyHorseReferenceKey.provider &&
		key.model === happyHorseReferenceKey.model &&
		key.route === happyHorseReferenceKey.route &&
		key.operation === operation
	);
}
export const isHappyHorseFrame = (key: Selection) => matches(key, happyHorseFrameKey.operation);
export const isHappyHorseReference = (key: Selection) =>
	matches(key, happyHorseReferenceKey.operation);
export const isHappyHorseGeneration = (key: Selection) =>
	matches(key, "text-to-video") || isHappyHorseReference(key) || isHappyHorseFrame(key);
