// Proofs already stored with issued jobs. Each binding was signed by the build before Seedance 2.5
// Ext took clips and sounds, so a change here would withhold those jobs' results.
import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { distinctFrameOutput, frameInputProof, submittedFile } from "./frame-input";

const sign = (...parts: unknown[]) =>
	createHmac("sha256", "golden").update(JSON.stringify(parts)).digest("hex");
const links = [
	"http://a.example.com/1.png?sig=1#x",
	"https://b.example.com/2.png?sig=2",
	"https://a.example.com/1.png?sig=3",
];

test.each([
	[
		"seedance-2-ext",
		"image-reference-to-video",
		3,
		9,
		"f668106d1b0f4b0c71fe7367e8618785a530618dc1cd47a7b4e32007f12a2c10",
	],
	[
		"seedance-2.5-ext",
		"image-reference-to-video",
		3,
		30,
		"98f50090bc8b93d1ab59b8fe110eeccf13ae3b14146e94abed85fa9276cf7696",
	],
	[
		"wan2.6",
		"first-frame-to-video",
		1,
		30,
		"3ac7dbe28498d5c3922356c76dffcfa3557ade3f2dee0a3aad6532006f22e50b",
	],
	[
		"grok-video-1.5",
		"first-and-last-frame-to-video",
		2,
		30,
		"0557adb94f5d22ddaac3f3d5f35a84b17bb3bf7f71d87def1583f2497ae1b69b",
	],
] as const)("%s %s keeps its stored proof", (model, operation, count, referenceLimit, binding) => {
	const key = { provider: "toapis", model, route: "POST /v1/videos/generations", operation };
	const issued = { rowDigest: "a".repeat(64), revision: "b".repeat(64), referenceLimit };
	const inputs = links.slice(0, count);
	const proof = frameInputProof(sign, "job", key, inputs, issued);
	expect(proof.binding).toBe(binding);
	const distinct = distinctFrameOutput(sign, "job", key, proof, count, issued);
	for (const link of inputs) expect(distinct?.(link)).toBe(false);
	expect(distinct?.("https://a.example.com/1.png?sig=9")).toBe(true);
	expect(submittedFile(sign, "job", key, proof, count, issued)).toBeUndefined();
});

const mixed = {
	provider: "toapis",
	model: "seedance-2.5-ext",
	route: "POST /v1/videos/generations",
	operation: "multimodal-reference-to-video",
};
const proofFor = (mediaCounts: unknown, count = 3) => {
	const issued = { rowDigest: "a".repeat(64), revision: "b".repeat(64), mediaCounts };
	const inputs = Array.from({ length: count }, (_, i) => links[i % 3]);
	const proof = frameInputProof(sign, "job", mixed, inputs, issued);
	return [sign, "job", mixed, proof, undefined, issued] as const;
};

test("images are compared exactly, clips and sounds by their file", () => {
	const input = proofFor({ v: 1, image: 1, video: 1, audio: 1 });
	const distinct = distinctFrameOutput(...input);
	const file = submittedFile(...input);
	for (const [link, isDistinct, isFile] of [
		["https://a.example.com/1.png?sig=1", false, true],
		["https://b.example.com/2.png?sig=9", false, true],
		["https://a.example.com/1.png?sig=9", false, true],
		["https://c.example.com/result.mp4", true, false],
	] as const)
		expect([link, distinct?.(link), file?.(link)]).toEqual([link, isDistinct, isFile]);
	const imageOnly = proofFor({ v: 1, image: 2, video: 1, audio: 0 });
	expect(distinctFrameOutput(...imageOnly)?.("https://b.example.com/2.png?sig=9")).toBe(true);
	expect(submittedFile(...imageOnly)?.("https://b.example.com/2.png?sig=2")).toBe(false);
});

test.each([
	["too many images", { v: 1, image: 31, video: 1, audio: 0 }, 32],
	["images alone", { v: 1, image: 3, video: 0, audio: 0 }, 3],
	["a sound alone", { v: 1, image: 0, video: 0, audio: 3 }, 3],
	["another version", { v: 2, image: 1, video: 1, audio: 1 }, 3],
	["an extra role", { v: 1, image: 1, video: 1, audio: 1, frame: 0 }, 3],
] as const)("%s cannot vouch for a result, even when signed", (_, counts, count) => {
	expect(distinctFrameOutput(...proofFor(counts, count))).toBeUndefined();
	expect(submittedFile(...proofFor(counts, count))).toBeUndefined();
});
