import { expect, test } from "bun:test";
import { h3CombinedMediaMessage } from "../../../shared/video-studio/h3-local-references";
import { parseDerivedVideoRequest } from "../queue/derived-video";
import { parseFileRequest } from "./request";

const key = {
	provider: "poyo",
	model: "h3-max",
	route: "POST /api/generate/submit",
	operation: "reference-to-video",
};
const stage = {
	draft: crypto.randomUUID(),
	handle: crypto.randomUUID(),
	digest: "a".repeat(64),
	size: 64,
	deadline: Date.now() + 60_000,
	mime: "image/png",
	transform: "none",
};
const local = { kind: "file", stage };
const link = "https://images.example.com/one.png?sig=Keep%2BCase";
const draft = {
	model: key.model,
	operation: key.operation,
	prompt: "Image 1 and Image 3 guide the scene",
	options: { resolution: "768p", aspect_ratio: "3:4", duration: 5 },
	references: [`  ${link}  `, local, link],
};
const request = { operationKey: key, draft, count: 1, retryLimit: 0, acceptUnknown: false };

test("H3 Max file Review keeps the exact trimmed public link and both ordered positions", () => {
	expect(parseFileRequest(request)).toMatchObject({
		derivedVideoFile: true,
		referenceFiles: true,
		slots: [{ kind: "url", url: link }, local, { kind: "url", url: link }],
		uploads: [{ position: 2, positions: [2], handle: 0 }],
	});
	expect(parseDerivedVideoRequest(request)).toBeNull();
	const allLinks = { ...request, draft: { ...draft, references: [link, link] } };
	expect(parseFileRequest(allLinks)).toBeNull();
	expect(parseDerivedVideoRequest(allLinks)).not.toBeNull();
});

test("local references refuse combined media before reading any stage", () => {
	for (const wire of ["image_urls", "reference_video_urls", "reference_audio_urls", "frames"]) {
		const refusal = { error: "combined-media", reason: h3CombinedMediaMessage } as const;
		expect(parseFileRequest({ ...request, draft: { ...draft, [wire]: [] } })).toEqual(refusal);
		expect(
			parseFileRequest({ ...request, draft: { ...draft, options: { [wire]: [] } } }, "submit"),
		).toEqual(refusal);
	}
});

test("local reference parsing refuses injected links, WebP, overslot counts and consent on Review", () => {
	for (const references of [
		[local, "http://127.0.0.1/image.png"],
		[local, "https://user:pass@images.example.com/one.png"],
		[local, "https://upload-placeholder.example.org/reference#1"],
		Array.from({ length: 10 }, () => local),
		[link, { kind: "file", stage: { ...stage, mime: "image/webp" } }],
	]) {
		expect(parseFileRequest({ ...request, draft: { ...draft, references } })).toBeNull();
	}
	expect(parseFileRequest({ ...request, count: 2 })).toBeNull();
	expect(parseFileRequest({ ...request, acceptTerms: true })).toBeNull();
	expect(parseFileRequest({ ...request, acceptTerms: "true" }, "submit")).toBeNull();
	expect(parseFileRequest({ ...request, acceptTerms: true }, "submit")).toMatchObject({
		acceptTerms: true,
		acceptUnknown: false,
	});
});

test.each(["happywan", "happywan-prime"])(
	"%s refuses staged and mixed reference images before reading a file",
	(model) => {
		for (const references of [[local], [local, link]]) {
			const raw = {
				...request,
				operationKey: { ...key, model },
				draft: { ...draft, model, references },
			};
			expect(parseFileRequest(raw)).toBeNull();
			expect(parseDerivedVideoRequest(raw)).toBeNull();
		}
	},
);
