import { describe, expect, test } from "bun:test";
import { frameHold } from "#lib/components/video-studio/file-response.ts";
import {
	answerPositions,
	cooldownMessage,
	fileAnswerMessage,
	fileDisclosure,
	fileLimitMessage,
	fileUnavailableMessage,
	notCleanedLead,
	originalRotationNote,
} from "./file-edit";

test("only known file refusals say nothing was sent, and a cooldown rounds up", () => {
	expect(fileUnavailableMessage({ error: "dispatch-full" }, "Queue")).toBe(
		"All 20 dispatch places are in use. Nothing sent. Try Queue again when a place opens.",
	);
	expect(fileUnavailableMessage({ error: "dispatch-full" }, "Retry")).toEndWith(
		"Retry when a place opens.",
	);
	expect(fileUnavailableMessage(undefined, "Queue")).toBeNull();
	expect(fileUnavailableMessage({ error: "closing" }, "Retry")).toContain(
		"this Retry sent nothing",
	);
	expect(cooldownMessage(1001, "Queue again")).toEndWith(
		"Queue again after 1970-01-01 00:00:02 UTC.",
	);
	expect(cooldownMessage(1e300, "Retry")).toEndWith("Retry shortly.");
});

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
		"Poyo.ai allows ten uploads per account per 60-second window, shared by every key and signed-in session. Other activity can exhaust that window. If Poyo.ai throttles an upload, Siluet waits and tries again, and stops before the model request if the upload still fails.",
	);
	expect(cleaned.join(" ")).toContain(
		"2 files one at a time in reference order, then submits one potentially billable edit",
	);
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

test("only ToAPIs edits disclose separate unknown upload prices", () => {
	expect(
		fileLimitMessage({ provider: "poyo", limit: 10_000_000, size: 11_500_000 }, "file", false),
	).toBe("Poyo.ai accepts files up to 10.0 MB; this file is 11.5 MB. Export a smaller image.");
	const files = [
		{ position: 1, transform: "none", rotated: false },
		{ position: 2, transform: "none", rotated: false },
	] as const;
	const poyo = fileDisclosure("poyo", files, "unknown");
	expect(poyo).toEqual(fileDisclosure("poyo", files));
	expect(poyo.join(" ")).not.toMatch(/retention|anyone with|upload prices?|settlement/i);
	const toapis = fileDisclosure("toapis", files, "unknown");
	expect(toapis).toContain(
		"The edit and upload prices are unknown. Upload settlement time is unknown.",
	);
	expect(fileDisclosure("toapis", files)).toContain(
		"The edit estimate excludes the uploads. Upload price and settlement time are unknown.",
	);
	expect(toapis).toContain(
		"To start over, prepare the files and review a new request. The new request can incur upload and edit charges.",
	);
	expect(toapis.join(" ")).not.toMatch(/retention|anyone with|stored copies/i);
});

test("Review's file answer: the upload limit, the duplicate and the size limit, or null", () => {
	const options = { fileWord: "file", alternatives: false };
	expect(
		fileAnswerMessage(400, { error: "uploads", files: 11, provider: "poyo", limit: 10 }, options),
	).toBe(
		"Poyo.ai takes at most 10 uploaded files in one request. Replace 1 of them with public image links.",
	);
	expect(
		fileAnswerMessage(400, { error: "uploads", files: 16, provider: "poyo", limit: 10 }, options),
	).toBe(
		"Poyo.ai takes at most 10 uploaded files in one request. Replace 6 of them with public image links.",
	);
	expect(
		fileAnswerMessage(400, { error: "uploads", files: 9, provider: "toapis", limit: 8 }, options),
	).toBe(
		"ToAPIs allows at most 8 local reference images for this model. Replace 1 with public image links.",
	);
	for (const answer of [
		{ error: "uploads", files: 10, provider: "poyo", limit: 10 },
		{ error: "uploads", files: 11, provider: "toapis", limit: 16 },
		{ error: "uploads", files: 11, provider: "other", limit: 10 },
		{ error: "uploads", files: 11, provider: "poyo" },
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

describe("a video's local frames (G8c)", () => {
	const frames = { frames: ["start", "end"] } as const;
	const cleaned = { transform: "none", rotated: false } as const;
	const retry =
		"To start over, prepare the file and review a new request. The new video can incur a charge.";
	const cleaning =
		"Siluet sends only a cleaned private copy. Cleaning removed recognized EXIF, XMP, IPTC, authorship and AI-source tags and embedded Content Credentials. An embedded ICC profile stays; its creator, copyright, date, device names, descriptions and private fields can survive, as can visible watermarks.";
	const one =
		"Queue first uploads the file, then submits one potentially billable video using the hosted URL.";
	const repeat =
		"If an upload fails in a way that is safe to repeat, Siluet repeats the upload up to 5 times. A repeated upload can leave an extra copy on Poyo.ai, kept for up to 72 hours. The video request is sent once.";

	test("one upload and one potentially billable video", () => {
		for (const price of ["estimate", "unknown"] as const)
			expect(
				fileDisclosure("poyo", [{ position: 1, ...cleaned }], price, frames, { media: "video" }),
			).toEqual([
				one,
				repeat,
				cleaning,
				"Idle staged bytes expire after 15 minutes, and Siluet releases its copy after the transfer.",
				retry,
			]);
	});

	test("two uploads with starting frame first, one potentially billable video and the shared window", () => {
		for (const price of ["estimate", "unknown"] as const)
			expect(
				fileDisclosure(
					"poyo",
					[
						{ position: 1, ...cleaned },
						{ position: 2, transform: "reencoded-rotation", rotated: false },
					],
					price,
					frames,
					{ media: "video" },
				),
			).toEqual([
				"Queue first uploads 2 files one at a time, starting frame first, then submits one potentially billable video using the hosted URLs.",
				repeat,
				"Poyo.ai allows ten uploads per account per 60-second window, shared by every key and signed-in session. Other activity can exhaust that window. If Poyo.ai throttles an upload, Siluet waits and tries again, and stops before the model request if the upload still fails.",
				"Siluet sends only cleaned private copies. Cleaning removed recognized EXIF, XMP, IPTC, authorship and AI-source tags and embedded Content Credentials, and re-encoded the JPEG of the ending frame once at quality 95 to apply its rotation. An embedded ICC profile stays; its creator, copyright, date, device names, descriptions and private fields can survive, as can visible watermarks.",
				"Idle staged bytes expire after 15 minutes, and Siluet releases each copy once it is read for upload.",
				"To start over, prepare the files and review a new request. The new video can incur a charge.",
			]);
		const originals = fileDisclosure(
			"poyo",
			[
				{ position: 1, transform: "original", rotated: true },
				{ position: 2, transform: "original", rotated: true },
			],
			"estimate",
			frames,
			{ media: "video" },
		);
		expect(originals).toContain(
			`${notCleanedLead} Metadata removal is off in Settings, so Siluet sends the starting frame and ending frame to Poyo.ai unchanged, including any location, camera, authorship or AI-source metadata.`,
		);
		expect(originals).toContain(
			`${originalRotationNote} This applies to the starting frame and ending frame.`,
		);
	});

	test("one file in both frames is uploaded once", () => {
		for (const price of ["estimate", "unknown"] as const)
			expect(
				fileDisclosure("poyo", [{ position: 1, ...cleaned }], price, frames, {
					media: "video",
					shared: true,
				}),
			).toEqual([
				one,
				"The starting and ending frames are the same file; Siluet uploads it once.",
				repeat,
				cleaning,
				"Idle staged bytes expire after 15 minutes, and Siluet releases its copy after the transfer.",
				retry,
			]);
	});

	test("two identical copies: one is uploaded, and no copy is said to be read", () => {
		for (const price of ["estimate", "unknown"] as const) {
			const lines = fileDisclosure("poyo", [{ position: 1, ...cleaned }], price, frames, {
				media: "video",
				shared: true,
				unread: true,
			});
			expect(lines).toEqual([
				one,
				"The starting and ending frames are the same file; Siluet uploads it once.",
				repeat,
				cleaning,
				"Idle staged bytes expire after 15 minutes. Siluet uploads one of the identical copies and releases every copy when the uploads end.",
				retry,
			]);
			expect(lines.join(" ")).not.toContain("once it is read");
		}
	});

	test("the retry statement names the provider's retention, the model and ToAPIs' unknown cost", () => {
		expect(
			fileDisclosure(
				"toapis",
				[{ position: 1, ...cleaned }],
				"unknown",
				undefined,
				undefined,
				"Seedream 5.5",
			),
		).toContain(
			"If an upload fails in a way that is safe to repeat, Siluet repeats the upload up to 5 times. A repeated upload can leave an extra copy on ToAPIs, kept for up to 30 days by default. The Seedream 5.5 request is sent once. Each retry is another upload, and ToAPIs upload cost is unknown.",
		);
		expect(
			fileDisclosure(
				"poyo",
				[{ position: 1, ...cleaned }],
				"estimate",
				undefined,
				undefined,
				"Seedream 5.5",
			),
		).toContain(
			"If an upload fails in a way that is safe to repeat, Siluet repeats the upload up to 5 times. A repeated upload can leave an extra copy on Poyo.ai, kept for up to 72 hours. The Seedream 5.5 request is sent once.",
		);
	});

	test("an edit’s disclosure identifies an edit", () => {
		const edit = fileDisclosure("poyo", [{ position: 1, ...cleaned }]);
		expect(edit.join(" ")).toContain("submits one potentially billable edit using the hosted URL.");
		expect(edit.join(" ")).not.toContain("video");
	});
});

test("elements alone are disclosed as a generation, and every other request keeps its words", () => {
	const files = [
		{ position: 1, transform: "none", rotated: false },
		{ position: 2, transform: "original", rotated: true },
	] as const;
	for (const batch of [false, true])
		for (const count of [1, 2]) {
			const lines = (sources?: Parameters<typeof fileDisclosure>[3]) =>
				fileDisclosure(
					"poyo",
					files.slice(0, count),
					"estimate",
					sources,
					undefined,
					undefined,
					batch,
				);
			const alone = lines({ references: 0, elementViews: [2] }).join(" ");
			expect(alone).toContain("submits one potentially billable generation");
			expect(alone).toContain("The generation request is sent once.");
			expect(alone).not.toMatch(/\bedit/i);
			for (const beside of [undefined, { references: 1, elementViews: [2] }]) {
				expect(lines(beside).join(" ")).toContain("submits one potentially billable edit");
				expect(lines(beside).join(" ")).toContain("The edit request is sent once.");
			}
		}
});

test("a refusal the server explains is shown as it is", () => {
	const answer = { error: "signing-key", refused: "Nothing was sent. Restart." };
	for (const action of ["Queue", "Retry", "Review"] as const)
		expect(fileUnavailableMessage(answer, action)).toBe(answer.refused);
	expect(fileUnavailableMessage(null, "Queue")).toBeNull();
	// An unexpected failure has a message too, but may hide a queued job.
	const unexpected = { error: undefined, message: "Internal Error" };
	expect(fileUnavailableMessage(unexpected, "Queue")).toBeNull();
	for (const retry of [true, false])
		expect(frameHold(503, answer, true, retry)).toBe(answer.refused);
});
