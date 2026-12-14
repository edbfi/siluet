// What a derived video Review states and binds (catalog engine spec, "Families and
// admission", condition 5 and D6). Review shows each part, and the Review terms bind them, so a
// change to any of them makes an unclaimed Review stale.

import type { VideoQueueRow } from "../../../../shared/media-catalog/queue-row";
import type { ProviderId } from "../../../../shared/providers/connections";
import { videoSelection } from "../video-selection";
import type { CheckedFrame, DerivedVideoWording } from "./review/common";
import { poyoWording } from "./review/poyo/terms";
import { toapisWording } from "./review/toapis/terms";

const providerWording = {
	poyo: poyoWording,
	toapis: toapisWording,
} satisfies Record<ProviderId, typeof derivedVideoWording>;

/**
 * Everything a derived video Review shows and binds besides the request and its price. `input`
 * is the materialized request read by frame and reference wording. `frame` is a local starting
 * frame's checked size (G8c).
 */
export function derivedVideoWording(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
	frame?: CheckedFrame,
): DerivedVideoWording {
	const { provider } = row.key;
	if (!Object.hasOwn(providerWording, provider)) throw new Error("Unknown video Review provider.");
	const wording = providerWording[provider](row, input, frame);
	const selection = videoSelection(row.key.operation, input);
	return selection ? { ...wording, selection } : wording;
}
