import { expect, test } from "bun:test";
import { parseDerivedVideoRequest } from "../../server/services/queue/derived-video";
import { videoQueueRows } from "../media-catalog/video-queue";
import {
	checkVideoFields,
	createDerivedVideoDraft,
	type DerivedVideoDraft,
	frameErrorKey,
} from "./derived-video";
import { referenceErrorKey } from "./poyo-references";
import { wanGuidance } from "./wan-guidance";

const message = "Shorten each link to 8,192 characters or fewer.";
const link = (slot: number, length = 0) =>
	`https://images.example.com/${slot}.png?sig=`.padEnd(length, "a");

/** The composer's error on one slot, and whether the request parser takes the same draft. */
function check(row: (typeof videoQueueRows)[number], draft: DerivedVideoDraft, slot: string) {
	const request = {
		operationKey: row.key,
		draft,
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	};
	return {
		error: checkVideoFields(row, draft).errors[slot],
		parsed: parseDerivedVideoRequest(request) !== null,
	};
}

test("every Poyo.ai reference and frame slot refuses exactly the links the parser refuses", () => {
	const checked = { references: 0, frames: 0 };
	for (const row of videoQueueRows) {
		for (const field of ["references", "frames"] as const) {
			const slots = field === "frames" ? row.frames?.length : row.references?.max;
			if (!slots) continue;
			checked[field]++;
			for (let slot = 1; slot <= slots; slot++) {
				const links = Array.from({ length: slots }, (_, i) => link(i + 1));
				const key =
					field === "frames"
						? frameErrorKey(row.frames?.[slot - 1]?.role ?? "")
						: referenceErrorKey(slot);
				const at = (value: string) =>
					check(
						row,
						{ ...createDerivedVideoDraft(row, "A calm sea"), [field]: links.with(slot - 1, value) },
						key,
					);
				expect(at(link(slot, 8192))).toEqual({ error: undefined, parsed: true });
				expect(at(link(slot, 8193))).toEqual({ error: message, parsed: false });
				// The parser counts the link as entered, before trimming.
				expect(at(`${link(slot, 8192)} `)).toEqual({ error: message, parsed: false });
			}
		}
	}
	expect(checked).toEqual({ references: 24, frames: 56 });
});

test("a long guidance clip shows the same message", () => {
	const rows = videoQueueRows.filter((row) => row.references && wanGuidance(row.key));
	expect(rows.length).toBeGreaterThan(0);
	for (const row of rows) {
		const { references: _, ...draft } = createDerivedVideoDraft(row, "A calm sea");
		const at = (length: number) =>
			check(row, { ...draft, referenceVideo: link(1, length) }, "referenceVideo");
		expect(at(8192)).toEqual({ error: undefined, parsed: true });
		expect(at(8193)).toEqual({ error: message, parsed: false });
	}
});
