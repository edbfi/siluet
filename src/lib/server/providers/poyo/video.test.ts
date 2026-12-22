import { describe, expect, test } from "bun:test";
import { matchesBillingOnly, observedResultLinks } from "../result-links";
import { readPoyoStatus } from "./status";
import { createPoyoVideo } from "./video";

// Fresh fixtures from the H3 Max, status and error-code pages:
// https://docs.poyo.ai/api-manual/video-series/h3-max.md
// https://docs.poyo.ai/api-manual/task-management/video-status.md
// https://docs.poyo.ai/api-manual/error-codes
const body = {
	model: "h3-max",
	input: {
		prompt: "A wave breaks.",
		duration: 5,
		resolution: "768p",
		aspect_ratio: "16:9",
		enable_safety_checker: false,
	},
};
const task = "wave_1";
const url = "https://media.example.org/wave.mp4";
const reply =
	(value: unknown, status = 200, headers?: HeadersInit) =>
	async () =>
		typeof value === "string"
			? new Response(value, { status, headers })
			: Response.json(value, { status, headers });
const error = (code: number, type: string) => ({
	code,
	error: { type, message: "DO NOT STORE the prompt echo" },
});

test("H3 submits the reviewed body once with the Bearer key", async () => {
	const calls: RequestInit[] = [];
	const video = createPoyoVideo(async (address, init) => {
		expect(address).toBe("https://api.poyo.ai/api/generate/submit");
		calls.push(init);
		return Response.json({
			code: 200,
			data: { task_id: task, status: "not_started", created_time: "2026-11-22T00:00:00" },
		});
	});
	expect(await video.submit("fixture", body)).toEqual({ kind: "accepted", taskId: task });
	expect(calls).toHaveLength(1);
	expect(calls[0].method).toBe("POST");
	expect(calls[0].redirect).toBe("error");
	expect(JSON.parse(String(calls[0].body))).toEqual(body);
	expect(new Headers(calls[0].headers).get("authorization")).toBe("Bearer fixture");
});

describe("submit outcomes", () => {
	test.each([
		["ID-only acknowledgement", reply({ code: 200, data: { task_id: task } }), "accepted"],
		["HTTP 400 validation", reply(error(400, "validation_error"), 400), "validation"],
		["HTTP 200 code 400", reply(error(400, "invalid_request_error")), "validation"],
		["content too long", reply(error(400, "content_too_long_error"), 400), "validation"],
		["file format", reply(error(400, "file_format_error"), 400), "validation"],
		["content moderation", reply(error(400, "content_moderation_error"), 400), "filtering"],
		["401 authentication", reply(error(401, "authentication_error"), 401), "authorization"],
		["402 insufficient credits", reply(error(402, "insufficient_credits_error"), 402), "quota"],
		["403 permission_denied", reply(error(403, "permission_denied_error"), 403), "permission"],
	] as const)("%s", async (_name, fetch, expected) => {
		const result = await createPoyoVideo(fetch).submit("fixture", body);
		expect(result).toEqual(
			expected === "accepted"
				? { kind: "accepted", taskId: task }
				: { kind: "rejected", reason: expected },
		);
		expect(JSON.stringify(result)).not.toContain("DO NOT STORE");
	});

	test.each([
		[
			"timeout",
			async () => {
				throw new DOMException("timed out", "TimeoutError");
			},
		],
		["HTTP 408", reply(error(408, "request_timeout"), 408)],
		["HTTP 500", reply(error(500, "internal_error"), 500)],
		["HTTP 502", reply("bad gateway", 502)],
		["HTTP 503", reply(error(503, "service_unavailable"), 503)],
		["business 503 on HTTP 200", reply(error(503, "upstream_error"))],
		["submit 404", reply(error(404, "not_found_error"), 404)],
		["unknown error type", reply(error(400, "unexpected_error"), 400)],
		["status/code mismatch", reply(error(403, "permission_denied_error"), 400)],
		["malformed JSON", reply("{not json")],
		["empty body", reply("")],
		[
			"task evidence beside an error",
			reply({ ...error(400, "validation_error"), data: { task_id: task } }),
		],
		[
			"error inside an acknowledgement",
			reply({ code: 200, data: { task_id: task, error: { type: "x" } } }),
		],
		[
			"error message inside an acknowledgement",
			reply({ code: 200, data: { task_id: task, error_message: "x" } }),
		],
		[
			"error message beside an acknowledgement",
			reply({ code: 200, error_message: "submission failed", data: { task_id: task } }),
		],
		[
			"failed status inside an acknowledgement",
			reply({ code: 200, data: { task_id: task, status: "failed" } }),
		],
		["invalid task ID", reply({ code: 200, data: { task_id: "bad id" } })],
		["429 on HTTP 200", reply(error(429, "rate_limit_error"))],
		[
			"429 with task evidence",
			reply({ ...error(429, "rate_limit_error"), data: { task_id: task } }, 429),
		],
	] as const)("%s stays uncertain", async (_name, fetch) => {
		expect(await createPoyoVideo(fetch).submit("fixture", body)).toEqual({ kind: "unknown" });
	});

	test("the Poyo limiter signature throttles and keeps Retry-After", async () => {
		const fetch = reply(error(429, "rate_limit_error"), 429, { "Retry-After": "17" });
		expect(await createPoyoVideo(fetch).submit("fixture", body)).toEqual({
			kind: "throttled",
			retryAfter: "17",
		});
	});
});

// https://poyo.ai/models/seedance-1-pro/llms.txt shows one video. The example
// MP4 does not guarantee a container or codec for original capture.
describe("Seedance 1.0 Pro text original", () => {
	const identity = { provider: "poyo", taskId: task, model: "seedance-1.0-pro" } as const;
	const source = "https://media.example.org/input";
	const clip = { file_type: "video", file_url: "https://media.example.org/clip.mov" };
	const data = { task_id: task, status: "finished", files: [clip], credits_amount: 43 };
	const original = {
		kind: "seedance-pro-text-original",
		model: identity.model,
		distinctOutput: (candidate: unknown) => candidate !== source,
	} as const;
	const read = (wire: unknown) =>
		readPoyoStatus(reply(wire), "fixture", task, "video", original, identity.model);
	const finished = (files: unknown) => read({ code: 200, data: { ...data, files } });

	test("refuses a crossed media kind or sealed model before reading", async () => {
		let calls = 0;
		const fetch = async () => {
			calls++;
			return Response.json({ code: 200, data });
		};
		for (const [media, model] of [
			["image", identity.model],
			["video", "happywan"],
		] as const)
			expect(await readPoyoStatus(fetch, "fixture", task, media, original, model)).toMatchObject({
				kind: "paused",
				reason: "unknown-status",
			});
		expect(calls).toBe(0);
	});

	test("keeps a single video for capture and Jobs regardless of preview format", async () => {
		for (const file of [
			clip,
			{ ...clip, file_name: "clip.mov", format: "mov", content_type: "video/quicktime" },
		]) {
			const observation = await finished([file]);
			expect(observation).toMatchObject({ state: "completed", resultUrl: clip.file_url });
			expect(observation).not.toHaveProperty("unsupportedVideoResult");
			expect(observedResultLinks(observation, identity)).toEqual([
				{ position: 1, role: "primary", state: "available", url: clip.file_url },
			]);
		}
	});

	test("a missing file or URL leaves the download retryable", async () => {
		for (const files of [undefined, [], [{ file_type: "video" }]]) {
			const observation = await finished(files);
			expect(observation).toMatchObject({ state: "completed", resultUrl: null });
			expect(observation).not.toHaveProperty("unsupportedVideoResult");
			const links = observedResultLinks(observation, identity) ?? [];
			expect(links.filter((link) => link.state === "available")).toBeEmpty();
		}
	});

	test("pauses before billing on ambiguous JSON, conflicting identity or errors", async () => {
		for (const wire of [
			{ code: 200, task_id: "other", data },
			{ code: 200, data: { ...data, model: "seedance-1.0-pro-fast" } },
			{ code: 200, data: { ...data, files: [clip, { ...clip, model_id: "other" }] } },
			{ code: 200, error_message: "failed", data },
			{ code: 200, data: { ...data, success: false } },
			JSON.stringify({ code: 200, data }).replace(
				'"file_type":',
				'"file_type":"image","file_type":',
			),
		])
			expect(await read(wire)).toEqual({
				kind: "paused",
				reason: "unknown-status",
				retryAfter: null,
			});
	});

	test("settles extra files, conflicting roles, failed files and echoes without a usable link", async () => {
		for (const files of [
			[clip, null],
			[clip, clip],
			[{ file_url: clip.file_url }],
			[{ ...clip, file_type: "image" }],
			[{ ...clip, type: "image" }],
			[{ ...clip, role: "input" }],
			[{ ...clip, label: "last_frame" }],
			[{ ...clip, status: "failed" }],
			[{ ...clip, error_message: "failed" }],
			[{ ...clip, file_url: source }],
		]) {
			const observation = await finished(files);
			expect(observation).toMatchObject({
				state: "completed",
				billing: { status: "reported", credits: "43" },
				unsupportedVideoResult: true,
				resultUrl: null,
			});
			expect(matchesBillingOnly(observation, identity)).toBe(true);
			const links = observedResultLinks(observation, identity) ?? [];
			expect(links.filter((link) => link.state === "available")).toBeEmpty();
		}
	});
});

describe("status", () => {
	test("guarded video withholds input echoes and rejected files from both Save and Jobs", async () => {
		const identity = { provider: "poyo", taskId: task, model: "pixverse-v7" } as const;
		const input = "https://media.example.org/input";
		const file = { file_type: "video", file_url: url, fallback_url: input };
		const distinct = (candidate: unknown) => candidate !== input;
		const check = (files: unknown[], distinctOutput: typeof distinct | undefined) =>
			createPoyoVideo(
				reply({
					code: 200,
					data: { task_id: task, status: "finished", credits_amount: 19, files },
				}),
			).status("fixture", task, { kind: "guarded-video", model: identity.model, distinctOutput });
		for (const [files, guard] of [
			[[file], undefined],
			[[{ ...file, file_url: input }], distinct],
			[[{ ...file, label: " input " }], distinct],
			[[{ ...file, role: "reference" }], distinct],
			[[{ ...file, success: false }], distinct],
			[[file, file], distinct],
		] as const) {
			const observation = await check([...files], guard);
			expect(observation).toMatchObject({
				state: "completed",
				billing: { status: "reported", credits: "19" },
				resultUrl: null,
				unsupportedVideoResult: true,
			});
			expect(matchesBillingOnly(observation, identity)).toBe(true);
			expect(observedResultLinks(observation, identity) ?? []).toBeEmpty();
		}
		const output = await check([file], distinct);
		expect(output).toMatchObject({ state: "completed", resultUrl: url });
		expect(matchesBillingOnly(output, identity)).toBe(false);
		expect(observedResultLinks(output, identity)).toEqual([
			{ position: 1, role: "primary", state: "available", url },
		]);
	});

	test("guarded video discards duplicate file fields without trusting duplicate charges", async () => {
		const identity = { provider: "poyo", taskId: task, model: "muse-video-2" } as const;
		const check = (extra: string) => {
			const wire = `{"code":200,"data":{"status":"finished","task_id":"${task}",
				${extra}"credits_amount":8,"files":[{"file_type":"video","model":"muse-video-2",
				"model":"discarded","file_url":"${url}"}]}}`;
			return createPoyoVideo(reply(wire)).status("fixture", task, {
				kind: "guarded-video",
				model: identity.model,
				distinctOutput: () => true,
			});
		};
		const held = await check("");
		expect(held).toMatchObject({
			state: "completed",
			billing: { status: "reported", credits: "8" },
			resultUrl: null,
			unsupportedVideoResult: true,
		});
		expect(matchesBillingOnly(held, identity)).toBe(true);
		expect(observedResultLinks(held, identity) ?? []).toBeEmpty();
		expect(await check('"credits_amount":4,')).toMatchObject({
			kind: "paused",
			reason: "unknown-status",
		});
	});

	test.each(["mp4", "mov"])(
		"shared HappyWan settles an echoed %s without Save or Jobs links",
		async (format) => {
			const identity = { provider: "poyo", taskId: task, model: "happywan" } as const;
			const files = [{ file_type: "video", file_url: url, format }];
			const response = reply({
				code: 200,
				data: { task_id: task, status: "finished", credits_amount: 19, files },
			});
			const observation = await readPoyoStatus(response, "fixture", task, "video", {
				kind: "happywan-original",
				model: identity.model,
				distinctOutput: (candidate) => candidate !== url,
			});
			expect(observation).toMatchObject({
				billing: { status: "reported", credits: "19" },
				resultUrl: null,
				unsupportedVideoResult: true,
			});
			expect(matchesBillingOnly(observation, identity)).toBe(true);
			expect(observedResultLinks(observation, identity) ?? []).toBeEmpty();
		},
	);

	test.each(["happywan", "happywan-prime"])(
		"%s verifies every raw MP4 declaration before download",
		async (model) => {
			const file = { file_type: "video", file_url: url };
			const check = (files: unknown, extra: Record<string, unknown> = {}) =>
				createPoyoVideo(
					reply({
						code: 200,
						data: { task_id: task, status: "finished", credits_amount: 19, files, ...extra },
					}),
				).status("fixture", task, model);
			for (const extra of [{ task_id: "other" }, { model: "other" }, { model_id: null }])
				expect(await check([file], extra)).toEqual({
					kind: "paused",
					reason: "unknown-status",
					retryAfter: null,
				});
			for (const good of [
				file,
				{
					...file,
					file_name: "out.MP4",
					format: "Mp4",
					content_type: " Video/MP4 ; x=y",
					label: "video",
				},
			])
				expect(await check([good])).toMatchObject({ resultUrl: url });
			for (const files of [
				[file, null],
				[null],
				{},
				[{ file_url: url }],
				[{ ...file, file_type: null }],
				...[
					{ format: "mov" },
					{ content_type: "video/quicktime" },
					{ file_name: "wrong.mov" },
					{ label: " Last_Frame " },
					...["file_name", "label", "content_type", "format"].flatMap((k) =>
						[null, 1, " "].map((v) => ({ [k]: v })),
					),
				].map((extra) => [{ ...file, ...extra }]),
			])
				expect(await check(files)).toMatchObject({
					state: "completed",
					unsupportedVideoResult: true,
					resultUrl: null,
					billing: { status: "reported", credits: "19" },
				});
			for (const files of [undefined, null, [], [{ file_type: "video" }]])
				expect(await check(files)).not.toHaveProperty("unsupportedVideoResult");
		},
	);

	const status = (value: unknown, http = 200) =>
		createPoyoVideo(reply(value, http, { "Retry-After": "30" })).status("fixture", task);
	const finished = (data: Record<string, unknown>) =>
		status({ code: 200, data: { task_id: task, status: "finished", ...data } });

	test("one video file of the acknowledged task completes with provider-reported credits", async () => {
		for (const [credits, billing] of [
			[undefined, null],
			[0, { status: "reported", credits: "0" }],
			[78.5, { status: "reported", credits: "78.5" }],
			[-1, null],
			["80", null],
		] as const)
			expect(
				await finished({ files: [{ file_type: "video", file_url: url }], credits_amount: credits }),
			).toEqual({
				kind: "observed",
				state: "completed",
				failureReason: null,
				billing,
				resultUrl: url,
				expiresAt: null,
				retryAfter: "30",
			});
	});

	test("missing, multiple, mixed or image files leave the result unavailable", async () => {
		const media = { file_type: "video", file_url: url };
		for (const files of [
			[media, media],
			[media, { file_type: "image", file_url: url }],
			[{ file_type: "image", file_url: url }],
		])
			expect(await finished({ files })).toMatchObject({
				state: "completed",
				resultUrl: null,
				unsupportedVideoResult: true,
			});
		for (const files of [
			undefined,
			[],
			[{ file_type: "video" }],
			[{ ...media, file_url: "http://x.test/a" }],
		])
			expect(await finished({ files })).toMatchObject({ state: "completed", resultUrl: null });
	});

	test("states map, failure messages are discarded and identity must match", async () => {
		for (const [state, expected] of [
			["not_started", "waiting"],
			["running", "running"],
			["failed", "failed"],
		]) {
			const observation = await status({
				code: 200,
				data: { task_id: task, status: state, error_message: "private upstream echo" },
			});
			expect(observation).toMatchObject({ kind: "observed", state: expected, resultUrl: null });
			expect(JSON.stringify(observation)).not.toContain("private upstream echo");
		}
		expect(await status({ code: 200, data: { task_id: "other", status: "finished" } })).toEqual({
			kind: "paused",
			reason: "unknown-status",
			retryAfter: "30",
		});
		expect(await status({ code: 200, data: { task_id: task, status: "queued" } })).toMatchObject({
			kind: "paused",
			reason: "unknown-status",
		});
	});

	test("access, missing task and temporary failures", async () => {
		for (const [value, http] of [
			[{ code: 401 }, 401],
			[{ code: 403 }, 403],
			[{ code: 401 }, 200],
			[{ code: 403 }, 200],
		] as const)
			expect(await status(value, http)).toMatchObject({ kind: "paused", reason: "authorization" });
		expect(await status({ code: 404 }, 404)).toMatchObject({
			kind: "paused",
			reason: "missing-task",
		});
		expect(await status({ code: 404 })).toMatchObject({ kind: "paused", reason: "missing-task" });
		// A 429, or code 429 on HTTP 200, is limited (G13e).
		for (const [value, http] of [
			[{ code: 429 }, 429],
			[{ code: 429 }, 200],
		] as const)
			expect(await status(value, http)).toEqual({
				kind: "temporary",
				retryAfter: "30",
				limited: true,
			});
		for (const [value, http] of [
			[{ code: 408 }, 408],
			[{ code: 500 }, 500],
			[{ code: 503 }, 200],
			["{bad", 200],
			[{ ...error(400, "x"), code: 200, data: { task_id: task, status: "finished" } }, 200],
		] as const)
			expect(await status(value, http)).toEqual({ kind: "temporary", retryAfter: "30" });
		expect(
			await createPoyoVideo(async () => {
				throw new Error("offline");
			}).status("fixture", task),
		).toMatchObject({ kind: "temporary" });
		expect(await createPoyoVideo(reply({})).status("fixture", "bad id")).toMatchObject({
			kind: "paused",
			reason: "missing-task",
		});
	});
});

test("a file_format_error on a body with frames is a media rejection; a text body keeps validation", async () => {
	const fetch = reply(error(400, "file_format_error"), 400);
	const frame = "https://files.poyo.ai/a.jpg";
	const framed = { ...body, input: { ...body.input, image_urls: [frame] } };
	const scalar = {
		model: "kling-2.1/standard",
		input: {
			prompt: body.input.prompt,
			duration: 5,
			start_image_url: frame,
			enable_safety_checker: false,
		},
	};
	const rejected = { kind: "rejected", reason: "media-input" } as const;
	expect(await createPoyoVideo(fetch).submit("fixture", framed)).toEqual(rejected);
	expect(await createPoyoVideo(fetch).submit("fixture", scalar)).toEqual(rejected);
	expect(await createPoyoVideo(fetch).submit("fixture", body)).toEqual({
		kind: "rejected",
		reason: "validation",
	});
	expect(
		await createPoyoVideo(fetch).submit("fixture", {
			...body,
			input: { ...body.input, image_urls: [] },
		}),
	).toEqual({ kind: "rejected", reason: "validation" });
});

test.each(["running", "failed", "finished"])(
	"conflicting H3 file identity pauses a %s task before recording billing",
	async (status) => {
		const task_id = "task",
			model = "h3-max";
		const file = { file_type: "video", file_url: "https://cdn.example.net/clip" };
		for (const field of ["task_id", "model", "model_id"])
			for (const level of ["root", "data", "file"]) {
				const conflict = { [field]: "other" };
				const response = {
					code: 200,
					...(level === "root" && conflict),
					data: {
						status,
						task_id,
						model,
						credits_amount: 20,
						...(level === "data" && conflict),
						files: [file, { ...file, ...(level === "file" && conflict) }],
					},
				};
				const result = await readPoyoStatus(
					async () => Response.json(response),
					"fixture",
					task_id,
					{ kind: "h3-original", model },
				);
				expect(result).toEqual({ kind: "paused", reason: "unknown-status", retryAfter: null });
			}
	},
);
