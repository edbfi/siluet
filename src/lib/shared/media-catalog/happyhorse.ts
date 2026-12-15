// Keep the exact key available to stored jobs independently of the current Queue projection.
export const happyHorseReferenceKey = {
	provider: "toapis",
	model: "happyhorse-1.1",
	route: "POST /v1/videos/generations",
	operation: "image-reference-to-video",
} as const;

export function isHappyHorseReference(
	key: Partial<Record<keyof typeof happyHorseReferenceKey, unknown>> | null | undefined,
) {
	return (
		key?.provider === happyHorseReferenceKey.provider &&
		key.model === happyHorseReferenceKey.model &&
		key.route === happyHorseReferenceKey.route &&
		key.operation === happyHorseReferenceKey.operation
	);
}
