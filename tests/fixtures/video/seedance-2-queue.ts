import { deriveRows } from "../../../scripts/media-catalog/derive";
import {
	queueRow,
	seedanceFrameCandidate,
	shippedRow,
} from "../../../scripts/media-catalog/queue-build";
import type { VideoQueueRow } from "../../../src/lib/shared/media-catalog/video-queue";

function seedance2FixtureRow(qualify: boolean): VideoQueueRow {
	const row = deriveRows().find(({ model }) => model === "seedance-2");
	if (!row) throw new Error("Missing Seedance 2 derivation.");
	const digest = qualify ? seedanceFrameCandidate(row) : undefined;
	if (qualify && !digest) throw new Error("Missing Seedance 2 candidate digest.");
	const projected = queueRow(row, "text-to-video", {
		seedanceDigests: digest ? [digest] : [],
		textFrameIssuers: [],
	});
	if (typeof projected === "string") throw new Error(projected);
	return shippedRow(projected) as VideoQueueRow;
}

export function heldSeedance2FixtureRow() {
	return seedance2FixtureRow(false);
}

export function qualifiedSeedance2FixtureRow() {
	return seedance2FixtureRow(true);
}
