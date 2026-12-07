import { expect, test } from "bun:test";
import { seedanceEditOperation } from "../media-catalog/registry";
import { frameReviewLabels, frameUrlProblem, readFrames, roleMedia } from "./keyframes";
import { editAcceptance, editDisclosures, sourceClipHint } from "./source-edit";

const source = "https://media.example.com/clips/take-3.mp4?X-Amz-Signature=abc#t=2";

test("the source slot is one trimmed public URL with its query and fragment", () => {
	expect(
		readFrames(seedanceEditOperation.roles, [{ role: "reference_video", url: ` ${source} ` }]),
	).toEqual({ frames: [{ role: "reference_video", url: source, hostname: "media.example.com" }] });
});

test.each([
	["no slot", []],
	[
		"two slots",
		[
			{ role: "reference_video", url: source },
			{ role: "reference_video", url: `${source}2` },
		],
	],
	["a frame role", [{ role: "first_frame", url: source }]],
	["an extra slot field", [{ role: "reference_video", url: source, kind: "url" }]],
])("%s is refused", (_, slots) => {
	expect(readFrames(seedanceEditOperation.roles, slots)).toHaveProperty("error");
});

test.each([
	["credentials", "https://user:pass@media.example.com/a.mp4"],
	["a private host", "https://192.168.1.20/a.mp4"],
	["a data URL", "data:video/mp4;base64,AAAA"],
	["an asset reference", "asset://clip-1"],
])("a source with %s is refused", (_, url) => {
	expect(frameUrlProblem("reference_video", url)).toBeString();
});

test("a 2,048-byte multibyte source is accepted and 2,049 bytes are refused", () => {
	const head = "https://media.example.com/";
	const sized = (size: number) => `${head}${"a".repeat(size - head.length - 4)}🌲`;
	expect(frameUrlProblem("reference_video", sized(2048))).toBeNull();
	expect(frameUrlProblem("reference_video", sized(2049))).toBe(
		"Source clip exceeds 2,048 UTF-8 bytes.",
	);
});

test("the Review label names the host without path, query or fragment", () => {
	const [label] = frameReviewLabels([
		{ role: "reference_video", url: source, hostname: "media.example.com" },
	]);
	expect(label).toBe("Source clip · media.example.com");
	for (const part of ["clips", "take-3", "X-Amz-Signature", "#t"])
		expect(label).not.toContain(part);
});

test("roles map to the media kind the estimator prices", () => {
	expect(roleMedia("reference_video")).toBe("video");
	expect(roleMedia("first_frame")).toBe("image");
	expect(roleMedia("last_frame")).toBe("image");
});

test("edit Review discloses the source, asset review, limits, length and charges, leaving the Save limit to Review", () => {
	expect(editDisclosures).toHaveLength(5);
	expect(editDisclosures[0]).toContain("complete source-clip URL, including any signed query");
	expect(editDisclosures[0]).toContain("The link must work without cookies or extra headers.");
	expect(editDisclosures[0]).not.toMatch(/processors|retention|API call logs/);
	expect(editDisclosures[1]).toContain("20 minutes per round by default");
	// Status checks continue in cycles (G13e).
	expect(editDisclosures[1]).toContain(
		"Siluet checks for the first 10 minutes, then for 5 minutes after each 5-minute pause. Refresh status in Jobs can check sooner unless ToAPIs asks Siluet to wait.",
	);
	expect(editDisclosures[1]).not.toContain("ten-minute");
	expect(editDisclosures[2]).toContain("official 50 MB");
	expect(editDisclosures[3]).toBe(
		"The edit follows the source duration. ToAPIs documents 2–15 seconds per video_with_roles clip; ToAPIs' model guide says editing reaches 30 seconds; BytePlus documents 4–30 seconds for an edit upstream; enforcement is unverified. Siluet does not measure a public URL. A source longer than 15 seconds can be charged for an edit Gallery may not save. A 15-second source plus its matching 15-second output accounts for 30 seconds of media handled. Gallery allows the returned clip up to 1 second over its limit for container rounding.",
	);
	expect(editDisclosures[4]).toContain("pre-authorizes an estimated token deposit");
	expect(editDisclosures[4]).toContain("usage.total_tokens");
	expect(editAcceptance).toBe(
		"I agree to send the complete source-clip URL to ToAPIs. I accept the unknown charge and Gallery Save limitations, including that a source longer than 15 seconds can be charged for an edit Gallery may not save, that a 15-second source plus its matching output accounts for 30 seconds of media handled, and the returned clip's one-second container allowance.",
	);
	for (const text of [sourceClipHint, editAcceptance, ...editDisclosures])
		expect(text).not.toMatch(/12.second|cannot save an edit/);
	// The source threshold is the edit's registry Save limit, so the two numbers cannot drift.
	for (const text of [sourceClipHint, editAcceptance, editDisclosures[3]])
		expect(text).toContain(`longer than ${seedanceEditOperation.save?.seconds} seconds`);
	expect(sourceClipHint).toBe(
		"Public HTTP or HTTPS video URL, up to 2,048 UTF-8 bytes. Siluet does not open, check or clean it before sending it to ToAPIs. ToAPIs documents 2–15 seconds per video_with_roles clip and BytePlus documents 4–30 seconds for an edit upstream; enforcement is unverified. Siluet recommends a 4–15-second source for a measured local file, but does not measure a public URL. A source longer than 15 seconds can be charged for an edit Gallery may not save; a 15-second source plus its matching 15-second output accounts for 30 seconds of media handled. Gallery allows the returned clip up to 1 second over its limit for container rounding.",
	);
});
