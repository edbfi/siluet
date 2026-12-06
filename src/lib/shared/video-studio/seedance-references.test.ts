import { expect, test } from "bun:test";
import {
	hiddenSeedanceReference,
	seedanceReferenceHint,
	seedanceReferenceLabel,
	seedanceReferenceLabelsFor,
	seedanceReferenceProblem,
	seedanceVideoReferenceCountError,
	seedanceVideoReferencePromptHint,
} from "./seedance-references";

const links = [
	"http://first.example.com/first.mov?token=first#frame",
	"https://second.example.com/second.mp4?token=second#frame",
	"https://third.example.com/third.mp4?token=third#frame",
];

test("one Mini video reference retains its accessible label, hint and hidden placeholder", () => {
	expect(seedanceReferenceLabel("video", 1)).toBe("Video reference");
	expect(hiddenSeedanceReference("video", 1)).toBe("[Video reference URL hidden]");
	expect(seedanceReferenceLabelsFor("video", links.slice(0, 1))).toEqual([
		"Video reference · first.example.com",
	]);
	expect(seedanceVideoReferencePromptHint(1)).toBe("Refer to the video as video 1 in your prompt.");
});

test.each([2, 3])(
	"%i Mini video references use numbered slots and host-only Review labels",
	(total) => {
		const urls = links.slice(0, total).reverse();
		const hosts = ["first", "second", "third"].slice(0, total).reverse();
		expect(urls.map((_, index) => seedanceReferenceLabel("video", index + 1, total))).toEqual(
			hosts.map((_, index) => `Video reference ${index + 1}`),
		);
		expect(urls.map((_, index) => hiddenSeedanceReference("video", index + 1, total))).toEqual(
			hosts.map((_, index) => `[Video reference ${index + 1} URL hidden]`),
		);
		expect(seedanceReferenceLabelsFor("video", urls)).toEqual(
			hosts.map((host, index) => `Video reference ${index + 1} · ${host}.example.com`),
		);
		expect(seedanceVideoReferencePromptHint(total)).toBe(
			"The ToAPIs guide gives ‘video 1’ as a prompt example.",
		);
	},
);

test("repeated Mini video links retain separate Review slots", () => {
	expect(seedanceReferenceLabelsFor("video", [links[0], links[0]])).toEqual([
		"Video reference 1 · first.example.com",
		"Video reference 2 · first.example.com",
	]);
});

test("Mini keeps distinct count and video slot errors, including a blank slot", () => {
	expect(seedanceVideoReferenceCountError).toBe("Enter one to three public video URLs.");
	expect(seedanceReferenceHint("video")).toBe(
		"Public HTTP or HTTPS video URL, up to 2,048 UTF-8 bytes.",
	);
	for (const url of ["", "file:///test.mp4", "https://owner@first.example.com/first.mp4"]) {
		expect(seedanceReferenceProblem("video", 2, url)).toBe(
			"Enter one public HTTP or HTTPS video URL without credentials, up to 2,048 UTF-8 bytes.",
		);
	}
	expect(seedanceReferenceProblem("video", 2, links[0])).toBeNull();
});

test("Mini image reference labels and HTTPS validation keep their behavior", () => {
	expect(seedanceReferenceLabelsFor("image", links.slice(1))).toEqual([
		"Reference image 1 · second.example.com",
		"Reference image 2 · third.example.com",
	]);
	expect(hiddenSeedanceReference("image", 2, 3)).toBe("[Reference image 2 URL hidden]");
	expect(seedanceReferenceProblem("image", 2, links[0])).toBe(
		"Reference image 2 requires a public HTTPS URL without credentials, up to 2,048 UTF-8 bytes.",
	);
});
