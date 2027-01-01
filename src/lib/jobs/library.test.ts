import { expect, test } from "bun:test";
import { automaticHeader, type Page } from "#lib/core/contract.ts";
import type { LibrarySearch } from "#lib/core/library.ts";
import {
	PromptsChanged,
	readSlice,
	refreshMatches,
	type Slice,
	shownItems,
	turn,
	withoutPrompts,
} from "./library.ts";

const filters = { model: "Pencil", prompt: "sand on the tide" };
const search: LibrarySearch = { view: "gallery", filters, after: "start" };

test("a private scan uses the body, continues past empty batches, and reports cumulative progress", async () => {
	const batches: Page<number>[] = [
		{ items: [], previous: "newer", next: "middle", scanned: 38, moreToScan: true },
		{ items: [11], previous: "other", next: "last", scanned: 25, moreToScan: true },
		{ items: [9, 7], scanned: 8 },
	];
	const cursors: string[] = [];
	const progress: number[][] = [];
	const { signal } = new AbortController();
	const result = await readSlice<number>(
		search,
		signal,
		false,
		(...args) => progress.push(args),
		async (path, init) => {
			expect(path).toBe("/library");
			expect(init.method).toBe("POST");
			expect(init.signal).toBe(signal);
			expect(new Headers(init.headers).get(automaticHeader)).toBe(String(cursors.length > 0));
			const body = JSON.parse(String(init.body));
			expect(body.filters).toEqual(filters);
			cursors.push(body.after);
			return Response.json(batches.shift());
		},
	);
	expect(cursors).toEqual(["start", "middle", "last"]);
	expect(progress).toEqual([
		[38, 0],
		[63, 1],
		[71, 3],
	]);
	expect(result.items).toEqual([11, 9, 7]);
	expect(result.previous).toBe("newer");
	expect(result.next).toBeUndefined();
});

test("scanning backwards returns newest first and stops with a cursor on a whole batch", async () => {
	const cursors: string[] = [];
	const result = await readSlice<number>(
		{ view: "jobs", filters, before: "older" },
		new AbortController().signal,
		true,
		() => {},
		async (_, init) => {
			const request = JSON.parse(String(init.body));
			cursors.push(request.before);
			expect(request.after).toBeUndefined();
			if (cursors.length === 1)
				return Response.json({
					items: [2, 1],
					previous: "newer",
					next: "older",
					scanned: 10,
					moreToScan: true,
				});
			expect(cursors).toHaveLength(2);
			return Response.json({
				items: Array.from({ length: 30 }, (_, i) => 32 - i),
				previous: "more",
				next: "middle",
				scanned: 40,
				moreToScan: true,
			});
		},
	);
	expect(result.items).toEqual(Array.from({ length: 32 }, (_, i) => 32 - i));
	expect([result.previous, result.next]).toEqual(["more", "older"]);
	expect(cursors).toEqual(["older", "newer"]);
});

test("a late response cannot publish a cancelled search, start another batch or report progress", async () => {
	const controller = new AbortController();
	const answer = Promise.withResolvers<Response>();
	let checks = 0;
	const read = readSlice(
		search,
		controller.signal,
		false,
		() => checks++,
		() => answer.promise,
	);
	controller.abort();
	answer.resolve(
		Response.json({ items: ["stale"], scanned: 1, next: "another", moreToScan: true }),
	);
	await expect(read).rejects.toHaveProperty("name", "AbortError");
	expect(checks).toBe(0);
});

test("a privacy change between batches or pages discards earlier matches", async () => {
	const page = { items: ["private"], start: {}, deletion: "1", next: "older", moreToScan: true };
	const pages = [page, { items: [], deletion: "2" }];
	await expect(
		readSlice(
			search,
			new AbortController().signal,
			false,
			() => {},
			async () => Response.json(pages.shift()),
		),
	).rejects.toBeInstanceOf(PromptsChanged);
	expect(() => turn([page], { items: [], start: { after: "older" }, deletion: "2" })).toThrow(
		PromptsChanged,
	);
});

test("privacy refresh keeps a metadata page in place but drops quotations and all prompt matches", () => {
	const file = { id: "a", title: "Test", promptLine: "Harbor", message: "About Harbor" };
	const page = { items: [file], start: { after: "newer" }, next: "older" };
	const [metadata] = withoutPrompts([page], false);
	expect(metadata?.items).toMatchObject([{ id: "a", title: "Test" }]);
	expect(metadata?.start).toEqual({ after: "newer" });
	expect(metadata?.next).toBe("older");
	expect(JSON.stringify(metadata)).not.toContain("Harbor");
	expect(withoutPrompts([page], true)[0]?.items).toEqual([]);
});

test("a long walk in either direction keeps one neighbour, with no repeats at moving boundaries", () => {
	let pages: Slice<number>[] = [];
	const ids = () => shownItems(pages, (n) => String(n));
	let peak = 0;
	for (let i = 1000; i > 0; i--) {
		pages = turn(pages, { items: [i + 1, i], start: { after: String(i + 2) } });
		peak = Math.max(peak, pages.length);
	}
	expect(peak).toBe(2);
	expect(ids()).toEqual([3, 2, 1]);
	pages = turn(pages, { items: [5, 4], start: { before: "3" }, previous: "5" });
	expect(ids()).toEqual([5, 4, 3, 2]);
	pages = turn(pages, { items: [], start: { before: "5" } });
	expect(ids()).toEqual([5, 4, 3, 2]);
	expect(pages[0]?.previous).toBeUndefined();
});

test("Back rechecks only visible matches, replacing stale rows without losing either outer cursor", async () => {
	const byId = (row: { id: string }) => row.id;
	const rows = ["a", "b", "c", "d"].map((id) => ({ id }));
	const pages = [
		{ start: { after: "start" }, previous: "newer", items: rows.slice(0, 3) },
		{ start: { after: "middle" }, next: "older", items: rows.slice(2) },
	];
	const result = await refreshMatches<{ id: string; updated?: boolean }>(
		{ view: "gallery", filters },
		pages,
		byId,
		new AbortController().signal,
		async (_, init) => {
			expect(new Headers(init.headers).get(automaticHeader)).toBe("true");
			expect(JSON.parse(String(init.body))).toEqual({
				view: "gallery",
				filters,
				ids: ["a", "b", "c", "d"],
			});
			return Response.json({ items: [{ id: "d" }, { id: "c", updated: true }, { id: "a" }] });
		},
	);
	expect(result[0]?.previous).toBe("newer");
	expect(result[1]?.next).toBe("older");
	expect(result.flatMap(({ items }) => items)).toEqual([
		{ id: "a" },
		{ id: "c", updated: true },
		{ id: "d" },
	]);
});
