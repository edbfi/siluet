import { expect, test } from "bun:test";
import * as toapisVideo from "./toapis-video-rows";

import { videoQueueRowFor } from "./video-queue";

test("offers the standard Mini at its largest documented tier", () => {
	const [row] = toapisVideo.toapisVideoRows;
	expect(row.key.model).toBe("seedance-2-mini");
	expect(row.fields).toContainEqual({
		wire: "resolution",
		kind: "enum",
		values: ["480p", "720p"],
		preselect: "720p",
	});
	expect(videoQueueRowFor(row.key)).toBe(row);
	expect(videoQueueRowFor({ ...row.key, model: "seedance-2-mini-global" })).toBeUndefined();
});

test("the browser JSON projection preserves every ToAPIs video export and field", () => {
	const decoded = JSON.parse(JSON.stringify(toapisVideo));
	expect(decoded).toStrictEqual(structuredClone({ ...toapisVideo }));
});
