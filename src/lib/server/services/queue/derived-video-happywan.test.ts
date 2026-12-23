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
import { wanMediaAddress } from "../../../shared/media-catalog/toapis-wan26";
import { validateDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { reviewSignerIn } from "../../db/review-signature";
import { happyWanGenerationMatches } from "../../providers/poyo/catalog/video/happywan";
import { now, openDelivery } from "../gallery/original-delivery.fixture";
import { createVideoAccess } from "../providers/video-access";
import { generationV8 } from "./contracts/happywan-generation-v8";
import { sharedDistinctOutput } from "./contracts/shared-video-claim";
import { sharedVideoReview } from "./contracts/shared-video-review";
import { videoDispatchCheck } from "./contracts/video-dispatch";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
	resolveDerivedVideo,
	resolveQueueVideo,
} from "./derived-video";
import { derivedVideoWording } from "./derived-video/review";

for (const model of poyoHappyWanModels)
	for (const operation of happyWanOperations)
		test(`Poyo.ai ${model} ${operation} limits prompts, media and every output cell against both schemas`, () => {
			const { row, operationKey, frames, references, draft, raw, request, expected } =
				happyWanRequest(model, operation);
			if (frames?.length !== 2)
				expect(
					parseDerivedVideoRequest({ ...raw, draft: { ...draft, separateClosingLink: true } }),
				).toBeNull();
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
				{ ...draft, options: { ...draft.options, aspect_ratio: "auto" } },
				{ ...draft, options: { ...draft.options, aspect_ratio: "adaptive", resolution: "4K" } },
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
					const options = { ...draft.options, duration: 2, resolution, aspect_ratio };
					const body = resolveDerivedVideo({ ...request, draft: { ...draft, options } })?.body;
					expect(body).toEqual({ model, input: { ...expected.input, ...options } });
					const words = derivedVideoWording(row, body?.input);
					expect(references ? words.references?.[0] : words.selection).toContain(
						`${resolution} · ${aspect_ratio}`,
					);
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
			errors: { referenceAudio: message, ...(images && { "reference-1": message }) },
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

const pair = "first-and-last-frame-to-video";
for (const model of poyoHappyWanModels)
	test(`${model} preserves the original paired request and accepts one separate closing link`, () => {
		const { raw, draft, operationKey, row } = happyWanRequest(model, pair);
		const [start, end] = happyLinks;
		const schemas = derivedVideoRows.schemas(operationKey);
		if (!schemas?.rest) throw Error("Missing HappyWan schemas");
		for (const separate of [false, true]) {
			const request = parseDerivedVideoRequest({
				...raw,
				draft: { ...draft, ...(separate && { separateClosingLink: true }) },
			});
			if (!request) throw Error("Missing paired request");
			const resolved = resolveQueueVideo(request, derivedVideoRows);
			if (resolved?.provider !== "poyo") throw Error("Missing paired body");
			expect(JSON.stringify(resolved.body)).toBe(
				JSON.stringify({
					model,
					input: {
						aspect_ratio: "16:9",
						duration: 45,
						generate_audio: false,
						resolution: "1080p",
						image_urls: separate ? [start] : [start, end],
						...(separate && { last_frame_url: end }),
						output_format: "mp4",
						reference_task_type: "auto",
						return_last_frame: false,
					},
				}),
			);
			expect(sharedVideoReview(resolved)).toMatchObject({
				version: 8,
				rowDigest: generationV8.rows.poyo[model][pair],
				frames: 2,
			});
			if (!separate) {
				expect(request.draft).not.toHaveProperty("separateClosingLink");
				continue;
			}
			const normalized = { ...request.draft, frames: happyLinks };
			const matches = (input: Record<string, unknown>) =>
				happyWanGenerationMatches(row, schemas, input, normalized);
			expect(matches(resolved.body.input)).toBe(true);
			const repeated = { ...request.draft, frames: [start, start] };
			expect(resolveDerivedVideo({ ...request, draft: repeated })?.body.input).toMatchObject({
				image_urls: [start],
				last_frame_url: start,
			});
			for (const change of [
				{ image_urls: [start, end] },
				{ image_urls: [] },
				{ last_frame_url: start },
				{ last_frame_url: undefined },
			])
				expect(matches({ ...resolved.body.input, ...change })).toBe(false);
			for (const side of ["catalog", "rest"] as const) {
				const altered = structuredClone(schemas);
				const schema = altered[side]?.schema as {
					properties: { last_frame_url: { format: string } };
				};
				expect(schema.properties.last_frame_url).toMatchObject({ type: "string", format: "uri" });
				schema.properties.last_frame_url.format = "text";
				expect(
					resolveDerivedVideo(request, { ...derivedVideoRows, schemas: () => altered }),
				).toBeNull();
			}
		}
	});

test("Only a true selector on a complete HappyWan frame pair can split the links", () => {
	const { draft, raw } = happyWanRequest("happywan", pair);
	const split = { ...draft, separateClosingLink: true };
	for (const operationKey of [
		{ ...raw.operationKey, provider: "toapis", route: "POST /v1/videos/generations" },
		{ ...raw.operationKey, model: "h3-max-turbo" },
		{ ...raw.operationKey, route: "POST /other" },
	])
		expect(
			parseDerivedVideoRequest({
				...raw,
				operationKey,
				draft: { ...split, model: operationKey.model },
			}),
		).toBeNull();
	for (const separateClosingLink of [false, null, undefined, 1, "true", [], {}])
		expect(
			parseDerivedVideoRequest({ ...raw, draft: { ...draft, separateClosingLink } }),
		).toBeNull();
	for (const change of [
		{ frames: [happyLinks[1]] },
		{ frames: ["", happyLinks[1]] },
		{ frames: [happyLinks[0], { kind: "file", stage: { handle: "private" } }] },
		{ references: happyLinks },
		{ last_frame_url: happyLinks[1] },
		{ image_urls: happyLinks },
	]) {
		const request = parseDerivedVideoRequest({ ...raw, draft: { ...split, ...change } });
		expect(request && resolveDerivedVideo(request)).toBeNull();
	}
});

for (const separate of [false, true])
	test(`Standard signs and replays both frames with links ${separate ? "separate" : "together"}`, async () => {
		await using f = await openDelivery();
		const jobs = imageJobStore(f.db);
		const queue = await createDerivedVideoQueue(
			f.db,
			createVideoAccess(f.db, providerStore(f.db)),
			async (id, key, target, proof) => {
				f.calls.push("dispatch");
				const check = videoDispatchCheck(id, key, target, now, undefined, proof);
				await jobs.beginDispatch(id, "poyo", now, check);
				const accepted = { kind: "accepted", taskId: "shared-task" } as const;
				await jobs.recordSubmission(id, accepted, now, 0, undefined, undefined, check);
			},
			{
				now: () => now,
				feeds: async () => ({}),
			},
		);
		const { raw, draft } = happyWanRequest("happywan", pair);
		const split = { ...draft, separateClosingLink: true as const };
		const request = parseDerivedVideoRequest({ ...raw, draft: separate ? split : draft });
		if (!request) throw Error("Missing frame pair");
		const review = await queue.review("owner", request);
		if (!("token" in review) || !("input" in review.preview)) throw Error("Missing paired Review");
		expect(JSON.stringify(review.wording)).toContain(
			separate
				? "Poyo.ai receives the closing link separately."
				: "Poyo.ai receives both links together.",
		);
		expect(review.wording.framing).toContain(
			"This choice changes only how the closing link is sent.",
		);
		const start = "[Starting frame URL hidden]";
		const end = "[Ending frame URL hidden]";
		expect(review.preview.input.image_urls).toEqual(separate ? [start] : [start, end]);
		if (separate) expect(review.preview.input.last_frame_url).toBe(end);
		else expect(review.preview.input).not.toHaveProperty("last_frame_url");
		expect(JSON.stringify(review)).not.toMatch(/secret-link|one\.jpg|image\.jpg/);
		const click = { ...request, token: review.token, acceptUnknown: true, acknowledgeD4: true };
		for (const changed of [
			separate ? draft : split,
			...happyLinks.map((link, index) => ({
				...request.draft,
				frames: happyLinks.with(index, link.replace("secret-link", "other")),
			})),
		])
			expect(await queue.submit("owner", { ...click, draft: changed })).toEqual({
				error: "invalid",
			});
		expect(f.calls).toBeEmpty();
		const jobId = review.token.split(".")[0];
		expect(await queue.submit("owner", click)).toEqual({ jobId });
		const job = await jobs.get(jobId);
		if (!job?.contract) throw Error("Missing paired claim");
		const sign = await f.db.use(reviewSignerIn);
		const tags = happyLinks.map((link) =>
			sign("shared-single-video-input-v1", jobId, wanMediaAddress(new URL(link))),
		);
		const claim = JSON.parse(job.contract);
		expect(claim.inputTags).toEqual(tags);
		const contract = JSON.stringify({ ...claim, inputTags: tags.toReversed() });
		expect(sharedDistinctOutput({ ...job, contract }, sign)).toBeUndefined();
		const distinct = sharedDistinctOutput(job, sign);
		for (const link of happyLinks) expect(distinct?.(link.split("#")[0])).toBe(false);
		expect(distinct?.("https://example.org/output.mp4")).toBe(true);
		expect(await queue.submit("owner", click)).toEqual({ jobId });
		expect(f.calls).toEqual(["dispatch"]);
	});
