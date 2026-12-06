import { createHash } from "node:crypto";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { type QueueKey, sameQueueKey } from "../../../shared/media-catalog/queue-row";
import { toapisVideoRows } from "../../../shared/media-catalog/toapis-video-rows";
import type { VideoQueueRow } from "../../../shared/media-catalog/video-queue";

// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2/generation
const page = {
	accessed: "2026-12-06",
	sha256: "e7b6367ad6160c40da12209ff64bbfe8966defd653b04507e5e8938857a19c54",
};

const mini = {
	...toapisVideoRows[0],
	page,
	accountRegion: true,
	save: { seconds: 15, basis: "provider", quote: "4-15 seconds" },
	count: null,
	// The page explicitly documents the platform flag and the last-frame default.
	fixed: { disable_nsfw: false, return_last_frame: false },
	d4: { d4: "declared" },
	formats: ["mp4"],
	rateKey: "seedance-2-mini",
	basis: page.sha256,
} satisfies Omit<VideoQueueRow, "contract">;

const row: VideoQueueRow = {
	...mini,
	contract: createHash("sha256").update(canonicalJson(mini)).digest("hex"),
};

export function toapisVideoQueueRowFor(key: QueueKey): VideoQueueRow | undefined {
	return sameQueueKey(key, row.key) ? row : undefined;
}
