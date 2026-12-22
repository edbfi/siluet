import { isDeepStrictEqual } from "node:util";
import { isRecord } from "../../../providers/connection-check";
import { generationV5 } from "./happywan-generation-v5";
import {
	matchesHappyWanPair as matchesPrior,
	type HappyWanPairProfile as PriorPairProfile,
	happyWanPairProfile as priorProfile,
} from "./happywan-pair-v1";

// The opt-in settings, frame limits and disclosure stay frozen. Pin the video
// and its evidence to the ToAPIs v5 pins, which v7 keeps for the current single video.
export function happyWanPairProfile(settings: Readonly<Record<string, unknown>>) {
	const prior = priorProfile(settings);
	if (!prior) return null;
	const { capture, exportBytes, freeBytes, preview } = generationV5.delivery;
	return structuredClone({
		issuer: prior.issuer,
		kind: prior.kind,
		version: 2,
		operationKey: prior.operationKey,
		rowDigest: generationV5.rows.toapis.happywan["text-to-video"],
		evidence: generationV5.providerEvidence.toapis,
		correlation: null,
		settings: prior.settings,
		result: prior.result,
		delivery: {
			capture,
			exportBytes,
			freeBytes,
			totalBytes: 2 * capture.bytes,
			video: preview,
			frame: prior.delivery.frame,
			notice: prior.delivery.notice,
		},
	} as const);
}

export type CurrentPairProfile = NonNullable<ReturnType<typeof happyWanPairProfile>>;
export type HappyWanPairProfile = PriorPairProfile | CurrentPairProfile;

export function matchesHappyWanPair(value: unknown): value is HappyWanPairProfile {
	if (!isRecord(value)) return false;
	if (value.version === 1) return matchesPrior(value);
	return (
		value.version === 2 &&
		isRecord(value.settings) &&
		isDeepStrictEqual(value, happyWanPairProfile(value.settings))
	);
}
