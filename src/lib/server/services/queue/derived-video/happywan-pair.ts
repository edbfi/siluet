import { isDeepStrictEqual } from "node:util";
import { standardProfile } from "../../../../shared/gallery/limits";
import { happyWanPairProfile } from "../contracts/happywan-pair-v1";
import { sharedVideoReview } from "../contracts/shared-video-review";
import type { DerivedVideoRequest } from "./request";
import { type DerivedVideoRows, resolveQueueVideo } from "./rows";

const textKey = {
	provider: "toapis",
	model: "happywan",
	route: "POST /v1/videos/generations",
	operation: "text-to-video",
} as const;

/** Offline qualification only. Keep the original opt-in draft intact for signing. */
export function resolveHappyWanPair(live: DerivedVideoRequest, rows: DerivedVideoRows) {
	const { key, draft } = live;
	if (!isDeepStrictEqual(key, textKey) || !Object.hasOwn(draft.options, "return_last_frame"))
		return null;
	const { return_last_frame, ...options } = draft.options;
	if (return_last_frame !== true) return null;

	// The v4 text row rejects media and extra settings. Submit also checks current evidence.
	const single = resolveQueueVideo({ ...live, draft: { ...draft, options } }, rows, "submit");
	if (single?.provider !== "toapis") return null;
	const base = sharedVideoReview(single);
	if (base?.version !== 4) return null;

	// Override only after the row's fixed false has been checked.
	const body = { ...single.body, return_last_frame } as const;
	const resolved = {
		...single,
		body,
		input: body,
		options: { ...single.options, return_last_frame } as const,
	};
	const { prompt, ...settings }: Readonly<Record<string, unknown>> = body;
	const profile = happyWanPairProfile(settings);
	if (
		!profile ||
		typeof prompt !== "string" ||
		profile.rowDigest !== base.rowDigest ||
		!isDeepStrictEqual(profile.evidence, base.evidence) ||
		sharedVideoReview(resolved) !== null
	)
		return null;
	const { frame } = profile.delivery;
	if (
		frame.bytes !== standardProfile.bytes ||
		frame.pixels !== standardProfile.pixels ||
		frame.edge !== standardProfile.edge
	)
		return null;
	return { resolved, base, profile };
}
