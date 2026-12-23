import { isDeepStrictEqual } from "node:util";
import { isRecord } from "../../../providers/connection-check";
import { generationV8 } from "./happywan-generation-v8";
import {
	matchesHappyWanPair as matchesPrior,
	type HappyWanPairProfile as PriorPairProfile,
	happyWanPairProfile as priorProfile,
} from "./happywan-pair-v2";

export const currentPairVersion = 3;

// Only the catalog changed. Keep v2's settings, evidence, disclosure and limits.
export function happyWanPairProfile(settings: Readonly<Record<string, unknown>>) {
	const prior = priorProfile(settings);
	if (!prior) return null;
	return {
		...prior,
		version: currentPairVersion,
		rowDigest: generationV8.rows.toapis.happywan["text-to-video"],
	} as const;
}

export type CurrentPairProfile = NonNullable<ReturnType<typeof happyWanPairProfile>>;
export type HappyWanPairProfile = PriorPairProfile | CurrentPairProfile;

export function matchesHappyWanPair(value: unknown): value is HappyWanPairProfile {
	if (!isRecord(value)) return false;
	if (value.version !== currentPairVersion) return matchesPrior(value);
	return isRecord(value.settings) && isDeepStrictEqual(value, happyWanPairProfile(value.settings));
}
