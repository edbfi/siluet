import { expect, test } from "bun:test";
import { composerRow, videoComposerPath } from "../../scripts/media-catalog/queue";
import {
	seedanceProTextCandidate,
	seedanceProTextKey,
} from "../../src/lib/server/providers/poyo/seedance-pro-text";
import { videoQueueRowFor } from "../../src/lib/server/providers/poyo/video-queue";
import { sameQueueKey } from "../../src/lib/shared/media-catalog/queue-row";
import { expandVideoComposerRows } from "../../src/lib/shared/media-catalog/video-cells-projection";
import { videoQueueRows } from "../../src/lib/shared/media-catalog/video-queue";
import { seedanceProComposer } from "./seedance-pro-composer";

test("the compact archive changes only Pro text and matches its held server row plus evidence", async () => {
	const { before, after, evidence } = seedanceProComposer();
	expect(before).toBe(await Bun.file(videoComposerPath).text());
	const held = videoQueueRowFor(seedanceProTextKey);
	const candidate = held && seedanceProTextCandidate(held, evidence);
	if (!candidate) throw new Error("Missing Seedance Pro candidate.");
	const rows = expandVideoComposerRows(JSON.parse(after));
	expect(rows).toStrictEqual(
		videoQueueRows.map((row) =>
			sameQueueKey(row.key, seedanceProTextKey) ? composerRow(candidate) : row,
		),
	);
});
