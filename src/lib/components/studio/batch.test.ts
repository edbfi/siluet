import { expect, test } from "bun:test";
import { changedTerms, copyLine, firstUploads, matchesReview } from "./batch.ts";

const editor = { composer: crypto.randomUUID(), revision: 4, attachments: ["a", "a"] };
const terms = {
	batch: "open",
	revision: 4,
	requiresUploadConsent: true,
	slots: [
		{ position: 1, copy: 1, transfer: "first" as const },
		{ position: 3, copy: 1, transfer: "first" as const },
	],
};
test("the composer distinguishes unreadable, reusable and in-progress uploads", () => {
	expect(copyLine({ position: 3, copy: 2, transfer: "unreadable" }, "replace")).toContain(
		"unusable",
	);
	expect(copyLine({ position: 3, copy: 1, transfer: "share" }, "no-expiry")).toContain(
		"No expiry supplied by ToAPIs",
	);
	expect(copyLine({ position: 3, copy: 1, transfer: "share" }, "in-progress")).toContain(
		"in progress",
	);
	expect(changedTerms(["price", "disclosure"])).toContain("price, disclosure");
});

test("a Review must renew each ready position and preserve pending bindings across progress", () => {
	const ready = [
		{ position: 1, handle: "first" },
		{ position: 3, handle: null },
	];
	const response = {
		batch: { terms, status: ["upload", "upload"] as "upload"[], position: 1 },
		provisional: true as const,
		unresolved: [],
		deadline: 1234,
		token: "provisional",
		files: [{ position: 1, stage: { handle: "first", deadline: 1234 } }],
	};
	expect(matchesReview(response, editor, ready)).toBe(true);
	expect(matchesReview({ ...response, files: [] }, editor, ready)).toBe(false);
	expect(
		matchesReview(
			{ ...response, files: [{ position: 3, stage: { handle: "first", deadline: 1234 } }] },
			editor,
			ready,
		),
	).toBe(false);
	expect(matchesReview(response, { ...editor, revision: 5 }, ready)).toBe(false);
	expect(
		matchesReview(response, editor, [
			{ position: 1, handle: "first" },
			{ position: 3, handle: "last" },
		]),
	).toBe(false);
	expect(matchesReview({ ...response, unresolved: ["price"] }, editor, ready)).toBe(true);
});

test("first uploads keep file positions, skip links and count repeated prepared bytes once", () => {
	const stage = { digest: "a", size: 12, mime: "image/png" };
	expect(firstUploads([])).toEqual([]);
	expect(
		firstUploads([
			{ position: 2, copy: { stage } },
			{ position: 3, copy: { stage: { ...stage, digest: "b" } } },
			{ position: 4, copy: { stage: { ...stage } } },
			{ position: 5, copy: { stage: null } },
		]),
	).toEqual([[2, 4], [3], [5]]);
});
