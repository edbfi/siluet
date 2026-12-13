import { expect, test } from "bun:test";
import { maxStageBytes } from "#lib/server/services/media-staging/stages.ts";
import { videoByteLimit } from "#lib/server/services/video-media/limits.ts";
import { largeProfile, standardProfile, thumbnailByteLimit } from "#lib/shared/gallery/limits.ts";
import { mediaLimits } from "./private-media";

// The browser refuses a private file over its kind's limit, so each limit must equal the size the
// server accepts for that kind; otherwise a saved file the server kept could no longer be shown.
// The browser reads a saved image without its job, so an image takes the largest profile's bytes.
test("the browser's media limits match the server's", () => {
	expect(mediaLimits).toEqual({
		video: videoByteLimit,
		image: Math.max(standardProfile.bytes, largeProfile.bytes),
		staged: maxStageBytes,
		thumbnail: thumbnailByteLimit,
	});
	expect(mediaLimits.image).toBe(largeProfile.bytes);
});
