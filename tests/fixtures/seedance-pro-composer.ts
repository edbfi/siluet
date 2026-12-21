import { deriveRows } from "../../scripts/media-catalog/derive";
import {
	offlineSeedanceProText,
	seedanceProTextEvidence,
} from "../../scripts/media-catalog/providers/poyo/seedance-pro-text";
import { renderVideoComposerProjection } from "../../scripts/media-catalog/queue";
import {
	seedanceProTextCandidate,
	seedanceProTextKey,
} from "../../src/lib/server/providers/poyo/seedance-pro-text";
import { videoQueueRows } from "../../src/lib/server/providers/poyo/video-queue";
import { sameQueueKey } from "../../src/lib/shared/media-catalog/queue-row";
import { poyoVideoComposer } from "../../src/lib/shared/media-catalog/video-queue";

/** Run from the extracted archive. Keep the server projection held for ordinary 720p. */
export function seedanceProComposer() {
	const source = deriveRows().find((row) => row.model === seedanceProTextKey.model);
	const candidate = source && offlineSeedanceProText(source);
	const evidence = seedanceProTextEvidence();
	if (!candidate || !evidence) throw new Error("Missing Seedance Pro text evidence.");
	const held = videoQueueRows.filter(({ key }) => sameQueueKey(key, seedanceProTextKey));
	if (
		held.length !== 1 ||
		seedanceProTextCandidate(held[0], evidence)?.contract !== candidate.contract
	)
		throw new Error("Unexpected Seedance Pro text server projection.");

	const { revision, publishedAt } = poyoVideoComposer;
	const rows = videoQueueRows.map((row) => (row === held[0] ? candidate : row));
	return {
		before: renderVideoComposerProjection({ revision, publishedAt, rows: videoQueueRows }),
		after: renderVideoComposerProjection({ revision, publishedAt, rows }),
		evidence,
	};
}
