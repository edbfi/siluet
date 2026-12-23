import { isDeepStrictEqual } from "node:util";
import { standardProfile } from "../../../../shared/gallery/limits";
import { happyWanPairKey } from "../../../../shared/video-studio/happywan-pair";
import { generationV5 } from "../contracts/happywan-generation-v5";
import { happyWanPairProfile } from "../contracts/happywan-pair-v3";
import { originalWording, sharedVideoReview } from "../contracts/shared-video-review";
import type { DerivedVideoRequest } from "./request";
import type { DerivedVideoWording } from "./review/common";
import { type DerivedVideoRows, resolveQueueVideo } from "./rows";

/** Offline qualification only. Keep the original opt-in draft intact for signing. */
export function resolveHappyWanPair(live: DerivedVideoRequest, rows: DerivedVideoRows) {
	const { key, draft } = live;
	if (
		!isDeepStrictEqual(key, happyWanPairKey) ||
		!Object.hasOwn(draft.options, "return_last_frame")
	)
		return null;
	const { return_last_frame, ...options } = draft.options;
	if (return_last_frame !== true) return null;

	// The text row rejects media and extra settings. Submit also checks current evidence.
	const single = resolveQueueVideo({ ...live, draft: { ...draft, options } }, rows, "submit");
	if (single?.provider !== "toapis") return null;
	const base = sharedVideoReview(single);
	if (
		!base ||
		// Pair v3 inherits v2’s frozen v5 limits. Close it if the current single video moves away.
		!isDeepStrictEqual(base.delivery, generationV5.delivery) ||
		!("return_last_frame" in single.body) ||
		single.body.return_last_frame !== false
	)
		return null;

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

export function pairWording(
	written: DerivedVideoWording,
	projection: NonNullable<ReturnType<typeof resolveHappyWanPair>>,
): DerivedVideoWording {
	const { base, profile, resolved } = projection;
	const original = originalWording(written, base, resolved);
	return {
		...original,
		output:
			"Request one MP4 video and its last frame as a JPEG. ToAPIs does not state a clip count. If it returns multiple clips, Siluet saves neither video nor JPEG. ToAPIs still charges for the request. MP4 and the default 24 fps give no guarantee of codec or file size. The guide describes a watermark-free frame the size of the video. The frame may be absent. Its lifetime and the effect of video watermarking are unknown.",
		price: "The total charge and any surcharge for the JPEG are unknown.",
		save: [
			profile.delivery.notice,
			"Video preview requires AVC SDR with optional AAC-LC audio, up to 64 MiB, 2,206 pixels per edge and 2,088,960 total pixels. Allow 45 seconds plus one second for rounding. JPEG preview requires an upright image up to 80 MiB, 20 million pixels and 16,384 pixels per edge.",
		].join(" "),
		terms:
			"I accept Gallery’s Save limits and the risk of a charge even if either file is missing or cannot be saved. I authorize one submission with no uploads and no submission retries.",
	};
}
