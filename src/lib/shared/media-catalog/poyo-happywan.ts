import { frameOperations } from "./frame-roles";
export const happyWanOperations = [
	"text-to-video",
	...frameOperations,
	"reference-to-video",
] as const;

export const poyoHappyWanModels = ["happywan", "happywan-prime"] as const;

type CandidateKey = {
	provider?: unknown;
	model?: unknown;
	route?: unknown;
	operation?: unknown;
};

export function isPoyoHappyWan({ provider, model, route, operation }: CandidateKey) {
	return (
		provider === "poyo" &&
		route === "POST /api/generate/submit" &&
		poyoHappyWanModels.some((id) => id === model) &&
		happyWanOperations.some((mode) => mode === operation)
	);
}

export function isPoyoHappyWanPair(key: CandidateKey) {
	return key.operation === "first-and-last-frame-to-video" && isPoyoHappyWan(key);
}

// The two editions share both input schemas and one manual. Each operation still
// binds its own text, frame or image reference evidence.
export const happyWanInputs = {
	catalog: "e64abb04c3ea5ba6e706d582e430cd71da8c061d09f3dbd4c4bdf1ca7534e326",
	rest: "d75122ba159732eb8f5a10da427106f996ae5c801d1b513697eb427d70cbb958",
};

export const happyWanImageLimit = 50;
export function isHappyWanReference(key: CandidateKey) {
	return (
		key.provider === "poyo" &&
		key.route === "POST /api/generate/submit" &&
		key.model === "happywan" &&
		key.operation === "reference-to-video"
	);
}
