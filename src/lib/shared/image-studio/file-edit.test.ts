import { expect, test } from "bun:test";
import {
	answerPositions,
	fileAnswerMessage,
	fileDisclosure,
	fileLimitMessage,
	notCleanedLead,
	originalRotationNote,
} from "./file-edit";

test("an over-limit answer names the refusing provider and suggests ToAPIs only after Poyo.ai", () => {
	expect(
		fileLimitMessage({ provider: "poyo", limit: 10_000_000, size: 11_500_000 }, "cleaned copy"),
	).toBe(
		"Poyo.ai accepts files up to 10.0 MB; this cleaned copy is 11.5 MB. Choose ToAPIs or export a smaller image.",
	);
	expect(
		fileLimitMessage({ provider: "toapis", limit: 30_000_000, size: 31_000_000 }, "file"),
	).toBe("ToAPIs accepts files up to 30.0 MB; this file is 31.0 MB. Export a smaller image.");
	expect(
		fileLimitMessage(
			{ provider: "poyo", limit: 10_000_000, size: 11_000_000, position: 3 },
			"file",
		),
	).toBe(
		"Poyo.ai accepts files up to 10.0 MB; the file in reference 3 is 11.0 MB. Choose ToAPIs or export a smaller image.",
	);
	for (const answer of [null, {}, { provider: "other", limit: 1, size: 2 }, { provider: "poyo" }])
		expect(fileLimitMessage(answer, "file")).toBe("The file is too large for this provider.");
});

test("Review names each slot's preparation, the rotation note's slots and the Poyo.ai window", () => {
	const cleaned = fileDisclosure("poyo", [
		{ position: 1, transform: "none", rotated: false },
		{ position: 3, transform: "reencoded-rotation", rotated: false },
	]);
	expect(cleaned).toContain(
		"Poyo.ai allows ten uploads per account in any 60 seconds, shared by every key and signed-in session. Other activity on the account can throttle a later file and leave earlier copies hosted.",
	);
	expect(cleaned.join(" ")).toContain("up to 3 potentially billable requests");
	expect(cleaned.join(" ")).toContain("re-encoded the JPEG of reference 3 once at quality 95");
	expect(cleaned.some((line) => line.startsWith(notCleanedLead))).toBeFalse();
	const originals = fileDisclosure("toapis", [
		{ position: 2, transform: "original", rotated: true },
		{ position: 4, transform: "original", rotated: false },
		{ position: 5, transform: "original", rotated: true },
	]);
	expect(originals).toContain(
		`${notCleanedLead} Metadata removal is off in Settings, so Siluet sends references 2, 4 and 5 to ToAPIs unchanged, including any location, camera, authorship or AI-source metadata.`,
	);
	expect(originals).toContain(`${originalRotationNote} This applies to references 2 and 5.`);
	expect(originals.join(" ")).not.toContain("ten uploads");
	// One file keeps the single-file words.
	const single = fileDisclosure("poyo", [{ position: 1, transform: "original", rotated: true }]);
	expect(single).toContain(originalRotationNote);
	expect(single.join(" ")).toContain("Siluet sends this file to Poyo.ai unchanged");
	expect(single.join(" ")).not.toContain("ten uploads");
});

test("a derived edit has no ToAPIs alternative, and its disclosure says both prices are unknown", () => {
	expect(
		fileLimitMessage({ provider: "poyo", limit: 10_000_000, size: 11_500_000 }, "file", false),
	).toBe("Poyo.ai accepts files up to 10.0 MB; this file is 11.5 MB. Export a smaller image.");
	const files = [
		{ position: 1, transform: "none", rotated: false },
		{ position: 2, transform: "none", rotated: false },
	] as const;
	expect(fileDisclosure("poyo", files, "unknown").at(-1)).toBe(
		"The edit and upload prices are unknown. Settlement time is unknown. Starting again can create other copies and incur charges.",
	);
	expect(fileDisclosure("poyo", files).at(-1)).toContain("The edit estimate excludes the uploads.");
});

test("Review's file answer: the upload limit, the duplicate and the size limit, or null", () => {
	const options = { fileWord: "file", alternatives: false };
	expect(fileAnswerMessage(400, { error: "uploads", files: 11 }, options)).toBe(
		"Poyo.ai takes at most 10 uploaded files in one request. Replace 1 of them with public image links.",
	);
	expect(fileAnswerMessage(400, { error: "uploads", files: 16 }, options)).toBe(
		"Poyo.ai takes at most 10 uploaded files in one request. Replace 6 of them with public image links.",
	);
	for (const answer of [
		{ error: "uploads", files: 10 },
		{ error: "uploads", files: "11" },
		{ error: "uploads", files: 11.5 },
		{ error: "uploads" },
		{ error: "invalid" },
		null,
	])
		expect(fileAnswerMessage(400, answer, options)).toBeNull();
	// Today's duplicate and size sentences, byte for byte.
	expect(fileAnswerMessage(400, { error: "duplicate", positions: [1, 3] }, options)).toBe(
		"References 1 and 3 are the same. Remove the repeat before queuing.",
	);
	expect(fileAnswerMessage(400, { error: "duplicate", positions: [2, 4, 5] }, options)).toBe(
		"References 2, 4 and 5 are the same. Remove the repeat before queuing.",
	);
	expect(fileAnswerMessage(400, { error: "duplicate", positions: "1" }, options)).toBe(
		"Two references are the same. Remove the repeat before queuing.",
	);
	const over = { provider: "poyo", limit: 10_000_000, size: 11_000_000, position: 3 };
	expect(fileAnswerMessage(413, over, { fileWord: "cleaned copy", alternatives: true })).toBe(
		fileLimitMessage(over, "cleaned copy", true),
	);
	expect(fileAnswerMessage(413, over, options)).toBe(
		"Poyo.ai accepts files up to 10.0 MB; the file in reference 3 is 11.0 MB. Export a smaller image.",
	);
	expect(fileAnswerMessage(409, { error: "stale" }, options)).toBeNull();
});

test("with role counts, the disclosure, the size limit and the answers name each slot by role", () => {
	const sources = { references: 1, guides: 3 };
	const disclosure = fileDisclosure(
		"poyo",
		[
			{ position: 1, transform: "original", rotated: true },
			{ position: 3, transform: "original", rotated: false },
			{ position: 4, transform: "reencoded-rotation", rotated: false },
		],
		"unknown",
		sources,
	);
	expect(disclosure.join(" ")).toContain(
		"Siluet sends the source image and reference image 2 to Poyo.ai unchanged",
	);
	expect(disclosure.join(" ")).toContain("re-encoded the JPEG of reference image 3 once");
	expect(disclosure).toContain(`${originalRotationNote} This applies to the source image.`);
	// Without roles the words are today's.
	const plain = fileDisclosure("poyo", [
		{ position: 1, transform: "original", rotated: true },
		{ position: 3, transform: "original", rotated: false },
	]);
	expect(plain.join(" ")).toContain("Siluet sends references 1 and 3 to Poyo.ai unchanged");
	expect(plain).toContain(`${originalRotationNote} This applies to reference 1.`);
	const over = { provider: "poyo", limit: 10_000_000, size: 11_000_000, position: 1 };
	expect(fileLimitMessage(over, "file", false, sources)).toBe(
		"Poyo.ai accepts files up to 10.0 MB; the file in the source image is 11.0 MB. Export a smaller image.",
	);
	expect(fileLimitMessage({ ...over, position: 3 }, "file", false, sources)).toContain(
		"the file in reference image 2 is",
	);
	const options = { fileWord: "file", alternatives: false, sources };
	expect(fileAnswerMessage(413, over, options)).toBe(
		fileLimitMessage(over, "file", false, sources),
	);
	expect(fileAnswerMessage(400, { error: "duplicate", positions: [1, 3] }, options)).toBe(
		"Source image and reference image 2 are the same. Remove the repeat before queuing.",
	);
	expect(fileAnswerMessage(400, { error: "duplicate", positions: [2, 4] }, options)).toBe(
		"Reference images 1 and 3 are the same. Remove the repeat before queuing.",
	);
});

test("a duplicate answer's positions count only when each is a whole position from 1", () => {
	expect(answerPositions({ error: "duplicate", positions: [1, 3] })).toEqual([1, 3]);
	expect(answerPositions({ error: "duplicate", positions: [0, 1] })).toEqual([]);
	expect(answerPositions({ error: "duplicate", positions: [-1] })).toEqual([]);
	expect(answerPositions({ error: "duplicate", positions: [1.5] })).toEqual([]);
	expect(answerPositions(null)).toEqual([]);
});
