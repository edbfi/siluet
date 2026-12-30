import { expect, test } from "bun:test";
import type { GalleryItem } from "#lib/core/contract.ts";
import { byDay, joinPages } from "./gallery.ts";

const item = (id: string, savedAt: number): GalleryItem => ({
	id,
	name: `${id}.png`,
	type: "image/png",
	kind: "image",
	title: "Sketch 1",
	savedAt,
	size: 1,
});

test("joins pages without repeating a file, and keeps files of one moment in their order", () => {
	const later = { ...item("b", 2), preview: "/media/b.preview" };
	const { items: joined } = joinPages(
		"1",
		{ items: [item("a", 3), item("b", 2), item("c", 2)], deletion: "1" },
		{ items: [later, item("d", 1)], deletion: "1" },
	);
	expect(joined.map(({ id }) => id)).toEqual(["a", "b", "c", "d"]);
	expect(joined[1]).toBe(later);
});

test("prompts that were read before a deletion are dropped, and the files stay", () => {
	const named = (id: string, savedAt: number) => ({ ...item(id, savedAt), promptLine: "Harbor" });
	const old = { items: [named("a", 1)], deletion: "1" };
	const joined = joinPages("2", old, { items: [named("b", 2)], deletion: "2" });
	expect(joined).toEqual({ items: [named("b", 2), item("a", 1)], deletion: "2" });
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
