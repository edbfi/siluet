import { expect, test } from "bun:test";
import {
	buildToapisDerivedVideoBody,
	chooseVideoOption,
	createDerivedVideoDraft,
	validateDerivedVideoDraft,
} from "../../../../shared/video-studio/derived-video";
import { createToapisVideo } from "../video";
import { contractDigest } from "./frame-evidence";
import {
	seedance2TextBodyProblem,
	seedance2TextCandidates,
	seedance2TextEvidenceProblem,
} from "./seedance-2-text";

for (const row of seedance2TextCandidates) {
	const { model } = row.key;
	const standard = model === "seedance-2";
	const draft = createDerivedVideoDraft(row, "boat");
	const defaults = {
		duration: 5,
		resolution: standard ? "1080p" : "720p",
		aspect_ratio: "16:9",
		generate_audio: true,
	};
	const valid = (options: Record<string, unknown>) =>
		validateDerivedVideoDraft(row, { ...draft, options: { ...defaults, ...options } }).ok;
	test(`${model} text binds the exact descriptor and independent count note`, () => {
		expect(seedance2TextEvidenceProblem(row)).toBeNull();
		const { contract, countNote, ...rest } = row;
		expect(seedance2TextEvidenceProblem({ ...rest, contract })).toBeTruthy();
		const changed = { ...rest, countNote: { ...countNote, reviewed: "2026-12-15" } };
		expect(
			seedance2TextEvidenceProblem({ ...changed, contract: contractDigest(changed) }),
		).toBeTruthy();
		const body = buildToapisDerivedVideoBody(row, draft);
		expect(seedance2TextBodyProblem(body, draft)).toBeFalse();
		for (const extra of [
			{ n: 1 },
			{ return_last_frame: true },
			{ seed: 0 },
			{ image_with_roles: [] },
			{ client_business_id: "mine" },
		])
			expect(seedance2TextBodyProblem({ ...body, ...extra }, draft)).toBeTrue();
	});
	test(`${model} text offers the approved Gallery sizes for its edition`, () => {
		expect(draft.options).toEqual(defaults);
		expect(row.cells.offered).toHaveLength(standard ? 17 : 14);
		expect(row.cells.held).toHaveLength(standard ? 11 : 0);
		expect(row.cells.held.every((held) => held.state === "pending" && held.envelope)).toBeTrue();
		for (const aspect_ratio of ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "adaptive"]) {
			const hd = standard && ["16:9", "9:16", "1:1"].includes(aspect_ratio);
			for (const resolution of ["480p", "720p", "1080p", "4k"]) {
				const allowed = resolution === "1080p" ? hd : resolution !== "4k";
				for (const duration of [5, -1])
					expect(valid({ aspect_ratio, resolution, duration })).toBe(allowed);
				if (standard || resolution === "480p" || resolution === "720p")
					expect(
						row.cells.held.some(
							({ cell }) => cell.aspect_ratio === aspect_ratio && cell.resolution === resolution,
						),
					).toBe(!allowed);
			}
			expect(chooseVideoOption(row, draft.options, "aspect_ratio", aspect_ratio).options).toEqual({
				...defaults,
				aspect_ratio,
				resolution: hd ? "1080p" : "720p",
			});
		}
	});
	test(`${model} text requires explicit settings and a trimmed prompt within 4,000 bytes`, () => {
		for (let duration = 4; duration <= 15; duration++) expect(valid({ duration })).toBeTrue();
		for (const seed of [-1, 0, 4294967295]) expect(valid({ seed, watermark: false })).toBeTrue();
		for (const duration of [0, 3, 16, 5.25, "-1", "5", null, undefined])
			expect(valid({ duration })).toBeFalse();
		for (const seed of [-2, 1.2, 4294967296, "0", null]) expect(valid({ seed })).toBeFalse();
		for (const extra of [
			{ aspect_ratio: "auto" },
			{ aspect_ratio: undefined },
			{ generate_audio: "true" },
			{ watermark: null },
			{ watermark: 0 },
			{ output_format: "mp4" },
			{ video_operation: "generate" },
			{ count: 1 },
			{ tools: [] },
			{ callback: "url" },
			{ trace: true },
			{ client_business_id: "id" },
		])
			expect(valid(extra)).toBeFalse();
		const full = "🌊".repeat(1000);
		expect(validateDerivedVideoDraft(row, { ...draft, prompt: ` ${full} ` })).toMatchObject({
			ok: true,
			draft: { prompt: full },
		});
		for (const extra of [
			{ prompt: `${full}x` },
			{ prompt: "  " },
			{ frames: [] },
			{ references: [] },
			{ stage: "x" },
			{ referenceAudio: "url" },
		])
			expect(validateDerivedVideoDraft(row, { ...draft, ...extra }).ok).toBeFalse();
	});
}

test("Standard text Smart sends the selected 1080p framing with optional settings omitted", () => {
	const row = seedance2TextCandidates.find(({ key }) => key.model === "seedance-2");
	if (!row) throw Error("Missing Standard text");
	const draft = createDerivedVideoDraft(row, "boat");
	for (const aspect_ratio of ["16:9", "1:1", "9:16"]) {
		const selected = validateDerivedVideoDraft(row, {
			...draft,
			options: { ...draft.options, duration: -1, aspect_ratio },
		});
		if (!selected.ok) throw Error("Smart refused at 1080p");
		const body = buildToapisDerivedVideoBody(row, selected.draft);
		expect(JSON.stringify(body)).toBe(
			JSON.stringify({
				duration: -1,
				resolution: "1080p",
				aspect_ratio,
				generate_audio: true,
				disable_nsfw: false,
				return_last_frame: false,
				model: "seedance-2",
				prompt: "boat",
			}),
		);
	}
});

const auth = { key: "fixture", origin: "https://api.toapis.com" } as const;
const business = "siluet-test";
const url = "https://files.example.org/video.mp4";
const id = "task_1";
const model = "seedance-2";
const clip = JSON.stringify({ url });
function read(taskId: string | null, items: string, extra = "", resultFields = "") {
	const body = `{"id":"${id}","model":"${model}","object":"generation.task","status":"completed","client_business_id":"${business}","billing":{"status":"settled","credits":"12"},${extra}"result":{${resultFields}"type":"video","data":[${items}]}}`;
	return createToapisVideo(async () => new Response(body)).status(auth, business, taskId, model, {
		strictMp4: "seedance-text",
	});
}

for (const taskId of [null, id]) {
	test(`Seedance 2 text read by ${taskId ?? "business ID"} validates outer identity before retaining settlement`, async () => {
		const paused = { kind: "paused", reason: "unknown-status" };
		const billing = { status: "settled", credits: "12" };
		const settled = { kind: "observed", billing };
		const discarded = `${clip},{"model":"other","url":"first","url":"second"}`;
		expect(await read(taskId, discarded)).toMatchObject({
			...settled,
			resultUrl: null,
			unsupportedVideoResult: true,
		});
		for (const conflict of [
			'"task_id":"other",',
			'"client_business_id":"siluet-test",',
			'"generation":{"output_format":"mov","output_format":"mp4"},',
			'"generation":{},"generation":{},',
		])
			expect(await read(taskId, clip, conflict)).toMatchObject(paused);
		expect(await read(taskId, discarded, "", '"model":"other",')).toMatchObject(paused);
		expect(await read(taskId, '{"model_id":"other"}')).toMatchObject(paused);
		expect(
			await read(
				taskId,
				clip,
				'"usage":{"total_tokens":500},"generation":{"output_format":"mov"},',
			),
		).toMatchObject({
			kind: "observed",
			resultUrl: null,
			billing: { ...billing, totalTokens: 500 },
		});
		const ambiguousUsage = '"usage":{"total_tokens":100,"total_tokens":200},';
		const repeated = await read(taskId, clip, ambiguousUsage);
		expect(repeated).toMatchObject({ ...settled, resultUrl: url });
		expect(repeated).not.toHaveProperty("billing.totalTokens");
		const multiple = await read(taskId, discarded, ambiguousUsage);
		expect(multiple).toMatchObject({ ...settled, resultUrl: null, unsupportedVideoResult: true });
		expect(multiple).not.toHaveProperty("billing.totalTokens");
		expect(await read(taskId, discarded, '"id":"other",')).toMatchObject(paused);
		expect(await read(taskId, discarded, ambiguousUsage, '"type":"video",')).toMatchObject(paused);
		expect(
			await read(
				taskId,
				JSON.stringify({ url, format: null }),
				'"generation":{"output_format":null},',
			),
		).toMatchObject({ ...settled, resultUrl: url });
	});
}

test("web search usage does not change the result, settlement or total tokens", async () => {
	const completed = (search: boolean) => {
		const usage = { total_tokens: 721, ...(search && { tool_usage: { web_search: 3 } }) };
		return read(id, clip, `"usage":${JSON.stringify(usage)},`);
	};
	const ordinary = await completed(false);
	expect(ordinary).toMatchObject({
		resultUrl: url,
		billing: { status: "settled", credits: "12", totalTokens: 721 },
	});
	expect(await completed(true)).toEqual(ordinary);
});
