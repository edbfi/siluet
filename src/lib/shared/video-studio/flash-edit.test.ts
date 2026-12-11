import { expect, test } from "bun:test";
import { seedanceEditOperation } from "../media-catalog/registry";
import { parseVideo, previewVideo } from "./request";

const key = {
	provider: "toapis",
	model: "seedance-2-5-flash",
	route: "POST /v1/videos/generations",
	operation: "video-edit",
} as const;
const source = "https://source.example.com/private/take.mp4?sig=flash-fixture#t=2";
const prompt = "Turn the afternoon into a blue-hour dusk.";
const draft = {
	prompt: `  ${prompt}  `,
	resolution: "720p",
	generate_audio: true,
	frames: [{ role: "reference_video", url: ` ${source} ` }],
};
const request = { operationKey: key, draft, count: 1, retryLimit: 0, acceptTerms: false };

test("the public Flash edit builds only the reviewed operation body and labels the source by host", () => {
	const parsed = parseVideo(request);
	expect(parsed?.body).toEqual({
		model: key.model,
		prompt,
		video_operation: "edit",
		duration: -1,
		aspect_ratio: "adaptive",
		resolution: "720p",
		generate_audio: true,
		output_format: "mp4",
		return_last_frame: false,
		disable_nsfw: false,
		video_with_roles: [{ url: source, role: "reference_video" }],
	});
	if (!parsed) throw new Error("Missing Flash edit request");
	const preview = JSON.stringify(previewVideo(parsed));
	expect(preview).toContain("Source clip · source.example.com");
	for (const secret of [source, "/private/", "sig=", "#t=2", prompt])
		expect(preview).not.toContain(secret);
	expect(parseVideo({ ...request, draft: { ...draft, resolution: "480p" } })?.body).toMatchObject({
		resolution: "480p",
		generate_audio: true,
	});
	expect(
		parseVideo({ ...request, draft: { ...draft, generate_audio: false } })?.body,
	).toMatchObject({
		resolution: "720p",
		generate_audio: false,
	});
});

test("the public Flash edit rejects forged roles, sources and fixed or omitted options", () => {
	for (const fields of [
		{ frames: [{ role: "first_frame", url: source }] },
		{ frames: [...draft.frames, ...draft.frames] },
		{ frames: [{ ...draft.frames[0], url: "http://127.0.0.1/source.mp4" }] },
		{ frames: [{ ...draft.frames[0], url: `${source}${"x".repeat(2048)}` }] },
		{ frames: [{ ...draft.frames[0], real_avatar_group_id: "group" }] },
		{ resolution: "1080p" },
		{ aspect_ratio: "adaptive" },
		{ duration: -1 },
		{ output_format: "mov" },
		{ return_last_frame: false },
		{ seed: 1 },
		{ watermark: false },
		{ client_business_id: "siluet-forged" },
		{ tools: [{ type: "web_search" }] },
	])
		expect(parseVideo({ ...request, draft: { ...draft, ...fields } })).toBeNull();
	for (const keyChange of [
		{ provider: "poyo" },
		{ model: "seedance-2-5-flash-global" },
		{ route: "POST /v1/videos" },
		{ operation: "video-extension" },
		{ operation: "text-to-video" },
	])
		expect(parseVideo({ ...request, operationKey: { ...key, ...keyChange } })).toBeNull();
});

test("Flash resolves both tiers case-insensitively without changing the shipped edit parser", () => {
	for (const resolution of ["480P", "720P"]) {
		const variant = { ...request, draft: { ...draft, resolution } };
		const canonical = parseVideo({
			...variant,
			draft: { ...draft, resolution: resolution.toLowerCase() },
		});
		expect(canonical?.body).toMatchObject({ resolution: resolution.toLowerCase() });
		expect(parseVideo(variant)).toEqual(canonical);
		expect(parseVideo({ ...variant, operationKey: seedanceEditOperation.key })).toBeNull();
	}
	for (const resolution of ["1080P", "4K", " 720P ", 720])
		expect(parseVideo({ ...request, draft: { ...draft, resolution } })).toBeNull();
});
