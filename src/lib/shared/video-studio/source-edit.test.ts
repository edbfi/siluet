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
	expect(editDisclosures[2]).toBe(
		"ToAPIs' video_with_roles field caps each file at an official 50 MB. Its platform media-preparation ceiling is 100 MiB. ToAPIs documents 2–30 seconds per clip and 30 seconds total. Upstream, BytePlus lists MP4 or MOV (H.264 or HEVC), 4–30 seconds for an edit, 300–6,000 px per edge, a width-to-height ratio of 0.4–2.5, 24–60 fps and 200 MB. It refuses direct videos with real human faces. This route's enforcement is unverified. Siluet does not check them.",
	);
	expect(editDisclosures[3]).toBe(
		"The edit follows the source duration. ToAPIs documents 2–30 seconds per clip and 30 seconds total. BytePlus documents 4–30 seconds for an edit upstream. Enforcement is unverified. Siluet does not measure a public URL. An edit outside Gallery’s limits can still incur a charge. A 30-second source and its matching edit account for 60 seconds of media. Gallery allows the returned clip up to 1 second over its limit for container rounding.",
	);
	expect(editDisclosures[4]).toContain("pre-authorizes an estimated token deposit");
	expect(editDisclosures[4]).toContain("usage.total_tokens");
	expect(editAcceptance).toBe(
		"I agree to send the complete source-clip URL to ToAPIs. I accept the unknown charge even if Gallery cannot save the edit. I understand the 30-second Save limit, the one-second allowance for container rounding and that a 30-second source and matching edit account for 60 seconds of media.",
	);
	expect(editAcceptance).toContain(`${seedanceEditOperation.save?.seconds}-second Save limit`);
	expect(sourceClipHint).toBe(
		"Public HTTP or HTTPS video URL, up to 2,048 UTF-8 bytes. Siluet does not open, check or clean it before sending it to ToAPIs. ToAPIs documents 2–30 seconds per clip and 30 seconds total. BytePlus documents 4–30 seconds for an edit upstream. Enforcement is unverified. Siluet does not measure a public URL. An edit outside Gallery’s limits can still incur a charge. A 30-second source and its matching edit account for 60 seconds of media. Gallery allows the returned clip up to 1 second over its limit for container rounding.",
	);
});
