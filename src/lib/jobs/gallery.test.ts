import { expect, test } from "bun:test";
import type { GalleryItem } from "#lib/core/contract.ts";
import { maxDownloadFiles } from "#lib/core/media.ts";
import { byDay, selection } from "./gallery.ts";

const item = (id: string, savedAt: number): GalleryItem => ({
	id,
	name: `${id}.png`,
	type: "image/png",
	kind: "image",
	title: "Sketch 1",
	savedAt,
	size: 1,
});

test("selection survives page eviction without retaining prompts or unselected files", () => {
	const choice = selection(["a"], [], [{ ...item("a", 1), promptLine: "private" }, item("b", 2)]);
	expect(choice).toEqual([item("a", 1)]);
	const pair = selection(["a", "c", "c"], choice, [item("c", 3)]);
	expect(pair).toEqual([item("a", 1), item("c", 3)]);
	expect(selection(["c"], pair, [])).toEqual([item("c", 3)]);
	const many = Array.from({ length: maxDownloadFiles }, (_, i) => item(String(i), i));
	expect(selection(["a", ...many.map(({ id }) => id)], pair, many)).toEqual([
		item("a", 1),
		...many.slice(0, -1),
	]);
});

test("groups files by local day", () => {
	const at = (day: number, hour: number) => new Date(2030, 0, day, hour).getTime();
	const days = byDay(
		[item("a", at(9, 8)), item("b", at(9, 1)), item("c", at(8, 23)), item("d", at(2, 5))],
		at(9, 12),
	);
	expect(days.map(({ label, items }) => [label, items.length])).toEqual([
		["Today", 2],
		["Yesterday", 1],
		[new Intl.DateTimeFormat(undefined, { dateStyle: "long" }).format(at(2, 0)), 1],
	]);
});
