import { isDeepStrictEqual } from "node:util";
import { miniTextKey } from "../../../../shared/media-catalog/toapis-mini";
import { submitOfflineSeedancePair } from "../../../providers/toapis/video";
import {
	fixedSeedancePair,
	isSeedancePairModel,
	seedancePairDigest,
} from "../../../providers/toapis/video/seedance-2-pair";
import { isSharedOriginal } from "../review-signature";
import type { DerivedVideoRequest } from "./request";
import { type DerivedVideoRows, resolveQueueVideo } from "./rows";

export function projectSeedanceTextPair(live: DerivedVideoRequest, rows: DerivedVideoRows) {
	const { key, draft } = live;
	if (
		!isSeedancePairModel(key.model) ||
		!isDeepStrictEqual(key, { ...miniTextKey, model: key.model }) ||
		!Object.hasOwn(draft.options, "return_last_frame")
	)
		return null;
	const { return_last_frame, ...options } = draft.options;
	if (return_last_frame !== true) return null;
	const single = resolveQueueVideo({ ...live, draft: { ...draft, options } }, rows, "submit");
	if (
		single?.provider !== "toapis" ||
		!fixedSeedancePair(single.body) ||
		!("return_last_frame" in single.body) ||
		single.body.return_last_frame !== false
	)
		return null;
	const digest = seedancePairDigest(single.row);
	if (!digest) return null;
	return { digest, row: single.row, body: { ...single.body, return_last_frame } as const };
}

/** Offline qualification only. Re-read the pinned row at handoff and send no caller-supplied body. */
export function resolveSeedanceTextPair(live: DerivedVideoRequest, rows: DerivedVideoRows) {
	const prepared = projectSeedanceTextPair(live, rows);
	if (!prepared) return null;
	let sent = false;
	return {
		digest: prepared.digest,
		async submit(id: string, respond: (body: string) => Response | Promise<Response>) {
			const current = projectSeedanceTextPair(live, rows);
			if (
				sent ||
				typeof id !== "string" ||
				!isSharedOriginal(id) ||
				!current ||
				JSON.stringify(current.body) !== JSON.stringify(prepared.body)
			)
				return { kind: "rejected", reason: "validation" } as const;
			sent = true;
			return submitOfflineSeedancePair(prepared.body, `siluet-${id}`, respond);
		},
	};
}
