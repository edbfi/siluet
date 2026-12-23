import type { requestImageJson, TaskObservation } from "../../image-job";
import { decodePair, happyWanDelivery } from "./pair-result";

// HappyWan has no business-ID lookup. Only its own task can authorize
// a pair, including a rejected completion with an empty link window.
export function pairDestinations(observation: TaskObservation, taskId: string) {
	return happyWanDelivery(observation, taskId)?.reserve;
}

export function pairCompletion(observation: TaskObservation, taskId: string) {
	return !!happyWanDelivery(observation, taskId);
}

export function observedHappyWanPair(observation: TaskObservation, taskId: string) {
	return happyWanDelivery(observation, taskId)?.pair ?? null;
}

// Only a signed pair request authorizes both files (SPEC-happywan-last-frame).
// Never infer opt-in from a frame field on an ordinary HappyWan reply.
export function decodeHappyWanPair(
	response: Awaited<ReturnType<typeof requestImageJson>>,
	taskId: string,
	distinct: (url: string) => boolean,
): TaskObservation {
	return decodePair(response, taskId, distinct);
}
