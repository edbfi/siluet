import { expect, test } from "bun:test";
import {
	happyAudio as audio,
	happyLinks,
	happyWanRequest,
} from "../../../../../tests/fixtures/video/poyo-happywan";
import {
	happyWanOperations,
	poyoHappyWanModels,
} from "../../../shared/media-catalog/poyo-happywan";
import { validateDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { happyWanGenerationMatches } from "../../providers/poyo/catalog/video/happywan";
import { derivedVideoRows, parseDerivedVideoRequest, resolveDerivedVideo } from "./derived-video";
import { derivedVideoWording } from "./derived-video/review";

for (const model of poyoHappyWanModels)
	for (const operation of happyWanOperations)
		test(`Poyo.ai ${model} ${operation} limits prompts, media and every output cell against both schemas`, () => {
			const { row, operationKey, frames, references, draft, raw, request, expected } =
				happyWanRequest(model, operation);
			if (references)
				expect(
					parseDerivedVideoRequest(
						{ ...raw, draft: { ...draft, references: [{ role: "start", url: happyLinks[0] }] } },
						"review",
					),
				).toBeNull();
			expect(resolveDerivedVideo(request)?.body).toEqual(expected);
			if (frames?.length === 2) {
				const repeated = [happyLinks[0], happyLinks[0]];
				expect(
					resolveDerivedVideo({ ...request, draft: { ...draft, frames: repeated } })?.body.input
						.image_urls,
				).toEqual(repeated);
			}
			if (references) {
				const single = { ...draft, references: [happyLinks[0]], prompt: "  Image1  " };
				expect(resolveDerivedVideo({ ...request, draft: single })?.body.input).toEqual({
					...expected.input,
					reference_image_urls: single.references,
					prompt: "Image1",
				});
			}
			const invalidDrafts = [
				...[-1, 0, 1, 2.1, 46].map((duration) => ({
					...draft,
					options: { ...draft.options, duration },
				})),
				...[
					"output_format",
					"return_last_frame",
					"reference_task_type",
					"last_frame_url",
					"reference_audio_urls",
					"reference_video_urls",
					"callback_url",
				].map((name) => ({ ...draft, options: { ...draft.options, [name]: "invalid" } })),
				{ ...draft, prompt: "🌅".repeat(25001) },
				...(references
					? [
							{ ...draft, references: [] },
							{ ...draft, references: Array(model === "happywan" ? 51 : 11).fill(happyLinks[0]) },
							{ ...draft, references: ["https://user:password@example.org/input"] },
							{ ...draft, frames: [happyLinks[0]] },
						]
					: frames
						? [
								{ ...draft, frames: [...frames, happyLinks[0]] },
								{ ...draft, frames: frames.slice(1) },
								{
									...draft,
									frames: ["https://user:password@example.org/input", ...frames.slice(1)],
								},
							]
						: [
								{ ...draft, prompt: "   " },
								{ ...draft, frames: [happyLinks[0]] },
							]),
				...(!references ? [{ ...draft, references: [happyLinks[0]] }] : []),
				{ ...draft, frames: ["staged"], references: ["staged"] },
			];
			for (const draft of invalidDrafts)
				expect(resolveDerivedVideo({ ...request, draft })).toBeNull();
			for (const resolution of ["480p", "720p", "1080p"])
				for (const aspect_ratio of ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "adaptive"]) {
					const offered =
						aspect_ratio !== "adaptive" &&
						(resolution !== "1080p" || ["16:9", "1:1", "9:16"].includes(aspect_ratio));
					const options = { ...draft.options, duration: 2, resolution, aspect_ratio };
					const body = resolveDerivedVideo({ ...request, draft: { ...draft, options } })?.body;
					expect(body).toEqual(
						offered ? { model, input: { ...expected.input, ...options } } : undefined,
					);
					if (body) {
						const words = derivedVideoWording(row, body.input);
						expect(references ? words.references?.[0] : words.selection).toContain(
							`${resolution} · ${aspect_ratio}`,
						);
					}
				}
			for (const source of ["catalog", "rest"] as const) {
				const schemas = structuredClone(derivedVideoRows.schemas(operationKey));
				if (!schemas?.rest) throw new Error("Missing HappyWan schemas");
				const changed = schemas[source]?.schema as {
					properties: { duration: { default: number } };
				};
				changed.properties.duration.default = 8;
				expect(
					resolveDerivedVideo(request, { ...derivedVideoRows, schemas: () => schemas }),
				).toBeNull();
			}
		});

test("Standard alone accepts up to 50 ordered images and one independently numbered audio link", () => {
	const { raw, draft, expected } = happyWanRequest("happywan", "reference-to-video");
	for (const count of [1, 10, 11, 50]) {
		const references = Array.from({ length: count }, (_, i) => happyLinks[i % 2]);
		for (const generate_audio of [true, false]) {
			const options = { ...draft.options, generate_audio };
			for (const mixed of [true, false]) {
				const request = parseDerivedVideoRequest({
					...raw,
					draft: {
						...draft,
						references,
						options,
						...(mixed && { referenceAudio: ` ${audio} ` }),
					},
				});
				if (!request) throw new Error("Missing Standard request");
				expect(resolveDerivedVideo(request)?.body).toEqual({
					model: "happywan",
					input: {
						...expected.input,
						...options,
						reference_image_urls: references,
						...(mixed && { reference_audio_urls: [audio] }),
					},
				});
			}
		}
	}
});

test("Only the exact Standard reference key takes mixed guidance or an eleventh image", () => {
	for (const model of poyoHappyWanModels)
		for (const mode of happyWanOperations) {
			if (model === "happywan" && mode === "reference-to-video") continue;
			const { raw, draft } = happyWanRequest(model, mode);
			expect(
				parseDerivedVideoRequest({ ...raw, draft: { ...draft, referenceAudio: audio } }),
			).toBeNull();
			expect(
				parseDerivedVideoRequest({
					...raw,
					draft: { ...draft, references: Array(11).fill(happyLinks[0]) },
				}),
			).toBeNull();
		}
	const { raw, draft } = happyWanRequest("happywan", "reference-to-video");
	const mixed = { ...draft, referenceAudio: audio };
	for (const operationKey of [
		{ ...raw.operationKey, provider: "toapis", route: "POST /v1/videos/generations" },
		{ ...raw.operationKey, route: "POST /other" },
	])
		expect(parseDerivedVideoRequest({ ...raw, operationKey, draft: mixed })).toBeNull();
	const file = { kind: "file", stage: { handle: "private" } };
	for (const change of [
		{ references: [] },
		{ references: Array(51).fill(happyLinks[0]) },
		{ references: [file] },
		{ frames: happyLinks },
		{ referenceVideo: audio },
		{ reference_audio_urls: [audio] },
		{ referenceAudio: [audio, audio] },
		{ referenceAudio: file },
		{ referenceAudio: null },
		{ referenceAudio: undefined },
		{ referenceAudio: { role: "audio", url: audio } },
	])
		expect(parseDerivedVideoRequest({ ...raw, draft: { ...mixed, ...change } })).toBeNull();
	for (const link of [
		"",
		" ",
		"file:///local.wav",
		"https://user:pw@example.org/source",
		"http://127.0.0.1/",
		"https://localhost/a",
	]) {
		for (const change of [{ referenceAudio: link }, { references: [link] }]) {
			const request = parseDerivedVideoRequest({ ...raw, draft: { ...mixed, ...change } });
			expect(request && resolveDerivedVideo(request)).toBeNull();
		}
	}
	const shared = parseDerivedVideoRequest({
		...raw,
		draft: { ...mixed, referenceAudio: happyLinks[0] },
	});
	expect(shared && resolveDerivedVideo(shared)).toBeNull();
});

test("Each public link has an 8192 UTF-16 code unit ceiling before trimming", () => {
	const { raw, draft } = happyWanRequest("happywan", "reference-to-video");
	const long = `${audio}🌅`.padEnd(8192, "a");
	for (const role of ["audio", "image"]) {
		const parse = (link: string) =>
			parseDerivedVideoRequest({
				...raw,
				draft: {
					...draft,
					referenceAudio: role === "audio" ? link : audio,
					references: role === "image" ? [link] : happyLinks,
				},
			});
		const request = parse(long);
		expect(request && resolveDerivedVideo(request)).not.toBeNull();
		expect(parse(`${long} `)).toBeNull();
	}
});

test("HappyWan reports oversized audio and image links independently before trimming", () => {
	const { row, draft } = happyWanRequest("happywan", "reference-to-video");
	const oversized = (link: string) => `${link.padEnd(8192, "x")} `;
	const message = "Shorten each link to 8,192 characters or fewer.";
	for (const images of [false, true]) {
		const references = images ? [oversized(happyLinks[0])] : happyLinks;
		expect(
			validateDerivedVideoDraft(row, { ...draft, references, referenceAudio: oversized(audio) }),
		).toEqual({
			ok: false,
			errors: { referenceAudio: message, ...(images && { references: message }) },
		});
	}
});

test("Mixed HappyWan binds the independent maxima, ordered roles and narrower serialized body", () => {
	const { row, operationKey, request } = happyWanRequest("happywan", "reference-to-video");
	const draft = {
		...request.draft,
		references: happyLinks,
		referenceAudio: audio,
		prompt: "Image2 follows Audio1, then Image1.",
	};
	const input = resolveDerivedVideo({ ...request, draft })?.body.input;
	const schemas = derivedVideoRows.schemas(operationKey);
	if (!input || !schemas?.rest) throw new Error("Missing mixed HappyWan body");
	expect(input.prompt).toBe(draft.prompt);
	for (const side of ["catalog", "rest"] as const) {
		for (const [wire, maxItems] of [
			["reference_image_urls", 50],
			["reference_audio_urls", 10],
		] as const) {
			const altered = structuredClone(schemas);
			const schema = altered[side]?.schema as { properties: Record<string, { maxItems: number }> };
			expect(schema.properties[wire]).toMatchObject({
				type: "array",
				items: { type: "string", format: "uri" },
				minItems: 1,
				maxItems,
			});
			schema.properties[wire].maxItems--;
			expect(
				resolveDerivedVideo({ ...request, draft }, { ...derivedVideoRows, schemas: () => altered }),
			).toBeNull();
		}
	}
	for (const change of [
		{ reference_audio_urls: [audio, audio] },
		{ reference_audio_urls: [happyLinks[0]] },
		{ reference_audio_urls: undefined },
		{ reference_image_urls: [...happyLinks].reverse() },
		{ reference_video_urls: [audio] },
		{ image_urls: happyLinks },
		{ last_frame_url: audio },
	])
		expect(happyWanGenerationMatches(row, schemas, { ...input, ...change }, draft)).toBe(false);
});
