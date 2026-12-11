import { expect, test } from "bun:test";
import { offersCell } from "../video-studio/cells";
import type { VideoComposerRow } from "./queue-row";
import { toapisVideoRows } from "./toapis-video-rows";

import { videoQueueRowFor } from "./video-queue";

test("offers the standard Mini at its largest documented tier", () => {
	const [row] = toapisVideoRows;
	expect(row.key.model).toBe("seedance-2-mini");
	expect(row.fields).toContainEqual({
		wire: "resolution",
		kind: "enum",
		values: ["480p", "720p"],
		preselect: "720p",
	});
	expect(videoQueueRowFor(row.key)).toEqual(row);
	expect(videoQueueRowFor({ ...row.key, model: "seedance-2-mini-global" })).toBeUndefined();
});

test("the ToAPIs composer projection preserves every operation, field and offered cell", () => {
	const rows: readonly VideoComposerRow[] = toapisVideoRows;
	for (const { cells, ...row } of rows) {
		const composer = videoQueueRowFor(row.key);
		// Review signatures bind the serialized operation key.
		expect(JSON.stringify(composer?.key)).toBe(JSON.stringify(row.key));
		expect(composer).toEqual({
			...row,
			...(cells && {
				cells: {
					fields: cells.fields,
					offered: cells.offered.filter((cell) => offersCell(cells, cell)),
				},
			}),
		});
	}
});
