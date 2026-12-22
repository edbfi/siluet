import { describe, expect, test } from "bun:test";
import { matchesBillingOnly, observedResultLinks } from "../result-links";
import { createToapisVideo } from "./video";
import wanCheck from "./wan3.0-video.check.json";

const jobCredential = { key: "fixture", origin: "https://api.toapis.com" } as const;
const envelope = {
	id: "task_one",
	model: "seedance-2-5",
	object: "generation.task",
	status: "completed",
	client_business_id: "siluet-abc",
	billing: { status: "pending" },
};
test("a redirect cannot move a generation or a historical video lookup to the other host", async () => {
	const calls: string[] = [];
	const video = createToapisVideo(async (url, init) => {
		calls.push(`${init.method} ${url} ${init.redirect}`);
		return Response.redirect(
			init.method === "POST" ? "https://toapis.com" : "https://api.toapis.com",
			307,
		);
	});
	const legacy = { key: "old-fixture", origin: "https://toapis.com" } as const;
	expect(await video.submit("fixture", { model: envelope.model }, "new-id")).toEqual({
		kind: "unknown",
	});
	expect(await video.status(legacy, "old-id", null)).toMatchObject({ kind: "temporary" });
	expect(calls).toEqual([
		"POST https://api.toapis.com/v1/videos/generations error",
		"GET https://toapis.com/v1/videos/generations/old-id error",
	]);
});

test("lookup requires matching business ID and model, task reads require original task ID", async () => {
	const adapter = (body: unknown) => createToapisVideo(async () => Response.json(body));
	expect(await adapter(envelope).status(jobCredential, "siluet-abc", null)).toMatchObject({
		kind: "observed",
		taskId: "task_one",
		billing: { status: "pending" },
	});
	for (const edit of [
		{ model: "alias" },
		{ client_business_id: "other" },
		{ object: "task" },
		{ id: "../other" },
		// Rule 3: a `task_id` beside `id` must name the same task, on lookup too.
		{ task_id: "task_two" },
	]) {
		expect(
			await adapter({ ...envelope, ...edit }).status(jobCredential, "siluet-abc", null),
		).toMatchObject({ kind: "paused" });
	}
	expect(await adapter(envelope).status(jobCredential, "siluet-abc", "other")).toMatchObject({
		kind: "paused",
	});
});

test("ambiguous billing and expiry pause lookup and status before attachment or delivery", async () => {
	for (const fields of [
		'"billing":{"status":"pending","status":"settled","credits":"5"}',
		'"expires_at":1,"expires_at":1800000000',
	]) {
		const raw = JSON.stringify(envelope).replace('"billing":{"status":"pending"}', fields);
		const video = createToapisVideo(async () => new Response(raw));
		for (const id of [null, envelope.id])
			expect(await video.status(jobCredential, envelope.client_business_id, id)).toMatchObject({
				kind: "paused",
				reason: "unknown-status",
			});
	}
});

describe("measured Seedance extension", () => {
	const upload = "https://uploads.example.net/source.mp4";
	const primary = "https://cdn.example.net/extension.mp4";
	const alternate = "https://cdn.example.net/alternate.mp4";
	const distinctOutput = (value: unknown) => value !== upload;
	const profile = { strictMp4: "seedance-extension" } as const;
	test("no extension status transport without the receipt check", async () => {
		let reads = 0;
		const adapter = createToapisVideo(async () => {
			reads++;
			return Response.json(envelope);
		});
		for (const id of [null, envelope.id])
			expect(
				await adapter.status(
					jobCredential,
					envelope.client_business_id,
					id,
					envelope.model,
					profile,
				),
			).toMatchObject({ kind: "paused" });
		expect(reads).toBe(0);
	});

	for (const model of ["seedance-2-5", "seedance-2-5-flash"]) {
		const identity = { provider: "toapis", taskId: envelope.id, model } as const;
		function read(item: unknown, taskId: string | null = envelope.id) {
			const adapter = createToapisVideo(async () =>
				Response.json({
					...envelope,
					model,
					billing: { status: "settled", credits: "5" },
					usage: { total_tokens: 341 },
					result: { type: "video", data: [item] },
				}),
			);
			return adapter.status(jobCredential, envelope.client_business_id, taskId, model, {
				...profile,
				distinctOutput,
			});
		}

		test(`${model} settles an echo without supplying links`, async () => {
			for (const id of [null, envelope.id])
				for (const item of [
					{ url: upload, fallback_url: alternate },
					{ fallback_url: upload },
					{ url: "invalid", fallback_url: upload },
					{ url: "https://127.0.0.1/clip.mp4", fallback_url: upload },
				]) {
					const observation = await read(item, id);
					expect(observation).toMatchObject({
						state: "completed",
						taskId: envelope.id,
						billing: { status: "settled", credits: "5", totalTokens: 341 },
						unsupportedVideoResult: true,
						resultUrl: null,
						fallback: null,
					});
					expect(matchesBillingOnly(observation, identity)).toBeTrue();
					expect(observedResultLinks(observation, identity) ?? []).toBeEmpty();
				}
		});

		test(`${model} drops only an echoed alternate beside a valid primary`, async () => {
			for (const fallback_url of [upload, alternate]) {
				const observation = await read({ url: primary, fallback_url });
				expect(observation).toMatchObject({
					resultUrl: primary,
					fallback: fallback_url === upload ? null : alternate,
				});
				expect(matchesBillingOnly(observation, identity)).toBeFalse();
				const links = observedResultLinks(observation, identity);
				expect(links?.[0]).toMatchObject({ role: "primary", url: primary });
				if (fallback_url === upload) expect(links).toHaveLength(1);
				else expect(links?.[1]).toMatchObject({ role: "alternate", url: alternate });
			}
		});
	}
});

describe("shared HappyWan originals", () => {
	const identity = { provider: "toapis", taskId: envelope.id, model: "happywan" } as const;
	const clip = { url: "https://cdn.example.net/clip.mp4" };
	const video = { type: "video", data: [clip] };
	const source = "https://cdn.example.net/source.mp4";
	const alternate = "https://cdn.example.net/alternate.mp4";
	function read(result: unknown, expires_at?: unknown, generation?: unknown) {
		const adapter = createToapisVideo(async () =>
			Response.json({
				...envelope,
				model: identity.model,
				billing: { status: "settled", credits: "5" },
				result,
				generation,
				expires_at,
			}),
		);
		return adapter.status(jobCredential, null, envelope.id, identity.model, {
			strictMp4: "happywan-original",
			distinctOutput: (url) => url !== source,
		});
	}

	test.each([
		["input role", { ...video, role: "input" }, undefined],
		["echoed primary", { ...video, data: [{ url: source, fallback_url: alternate }] }, undefined],
		["failed item", { ...video, data: [{ ...clip, status: "failed" }] }, undefined],
		["multiple clips", { ...video, data: [clip, clip] }, 1_800_000_000],
		["string expiry", video, "1800000000"],
		["null expiry", video, null],
		["fractional expiry", video, 1.5],
	] as const)(
		"a matching charge survives %s without replacing a link",
		async (_, result, expiry) => {
			const observation = await read(result, expiry);
			expect(observation).toMatchObject({
				billing: { status: "settled", credits: "5" },
				unsupportedVideoResult: true,
				resultUrl: null,
				fallback: null,
			});
			expect(matchesBillingOnly(observation, identity)).toBe(true);
			expect(observedResultLinks(observation, identity) ?? []).toBeEmpty();
		},
	);

	test("an alternate stays in Jobs only when distinct and never supplies a shared Save", async () => {
		for (const fallback_url of [source, alternate]) {
			const observation = await read({ ...video, data: [{ ...clip, fallback_url }] });
			expect(observation).toMatchObject({ resultUrl: clip.url, fallback: null });
			const links = observedResultLinks(observation, identity);
			expect(links?.[0]).toMatchObject({ role: "primary", url: clip.url });
			if (fallback_url === source) expect(links).toHaveLength(1);
			else expect(links?.[1]).toMatchObject({ role: "alternate", url: alternate });
		}
	});

	test("a non-MP4 generation holds Save but keeps the identified Jobs link", async () => {
		const observation = await read(video, undefined, { output_format: "mov" });
		expect(observation).toMatchObject({ unsupportedVideoResult: true, resultUrl: null });
		expect(observedResultLinks(observation, identity)?.[0]).toMatchObject({ url: clip.url });
	});

	test("a conflicting task among multiple clips still pauses settlement", async () => {
		expect(await read({ ...video, data: [clip, { ...clip, task_id: "other" }] })).toMatchObject({
			kind: "paused",
			reason: "unknown-status",
		});
	});

	test("an omitted expiry allows retention and reported Unix seconds bound it", async () => {
		for (const seconds of [undefined, 1_800_000_000]) {
			const observation = await read(video, seconds);
			expect(observation).toMatchObject({
				resultUrl: clip.url,
				expiresAt: seconds === undefined ? null : 1_800_000_000_000,
			});
			expect(matchesBillingOnly(observation, identity)).toBe(false);
			expect(observedResultLinks(observation, identity)).toEqual([
				{ position: 1, role: "primary", state: "available", url: clip.url },
			]);
		}
	});
});

test("a provider-assigned business ID does not replace the acknowledged task on an uncorrelated read", async () => {
	const url = "https://cdn.example.net/wan.mp4";
	const video = createToapisVideo(async () =>
		Response.json({
			...envelope,
			model: "wan2.6",
			result: { type: "video", data: [{ url, client_business_id: "assigned" }] },
		}),
	);
	expect(await video.status(jobCredential, null, envelope.id, "wan2.6")).toMatchObject({
		kind: "observed",
		taskId: envelope.id,
		resultUrl: url,
	});
});

test("uncertain acknowledgements remain distinct from documented policy and access refusals", async () => {
	const draft = {
		model: "seedance-2-5",
		video_operation: "generate",
		duration: 5,
		aspect_ratio: "16:9",
		resolution: "720p",
		generate_audio: true,
		output_format: "mp4",
		return_last_frame: false,
		disable_nsfw: false,
		prompt: "fixture",
	} as const;
	for (const [status, data, expected] of [
		[
			400,
			{ error: { code: "invalid_request", type: "toapis_error" } },
			{ kind: "rejected", reason: "validation" },
		],
		[
			400,
			{ error: { code: "content_policy_violation" } },
			{ kind: "rejected", reason: "filtering" },
		],
		[
			403,
			{ error: { code: "access_denied", type: "toapis_error" } },
			{ kind: "rejected", reason: "authorization" },
		],
		[
			401,
			{ error: { code: "", type: "authentication_error" } },
			{ kind: "rejected", reason: "authorization" },
		],
		[400, { ...envelope, error: { code: "invalid_request" } }, { kind: "unknown" }],
		[
			400,
			{
				error: { code: "invalid_request", message: "Invalid input", param: null },
				request_id: "request-1",
			},
			{ kind: "rejected", reason: "validation" },
		],
		[
			400,
			{ error: { code: "invalid_request", param: { task_id: "task_one" } } },
			{ kind: "unknown" },
		],
		[400, { error: { code: "invalid_request", message: 17 } }, { kind: "unknown" }],
		[
			400,
			{ error: { code: "invalid_request" }, request_id: { id: "task_one" } },
			{ kind: "unknown" },
		],
		[401, { error: { type: "authentication_error", task_id: "task_one" } }, { kind: "unknown" }],
		[400, { error: { code: "invalid_request", task_id: "task_one" } }, { kind: "unknown" }],
		[
			400,
			{ error: { code: "content_policy_violation", task_id: "task_one" } },
			{ kind: "unknown" },
		],
		[403, { error: { code: "access_denied", task_id: "task_one" } }, { kind: "unknown" }],
		[403, { error: { code: "upstream_error" } }, { kind: "unknown" }],
		[429, { error: { code: "invalid_request" } }, { kind: "unknown" }],
		[503, { error: { code: "content_policy_violation" } }, { kind: "unknown" }],
		[200, { ...envelope, client_business_id: "other" }, { kind: "unknown" }],
		[200, envelope, { kind: "accepted", taskId: "task_one" }],
	] as const) {
		let calls = 0;
		const adapter = createToapisVideo(async (url, init) => {
			calls++;
			expect(url).toBe("https://api.toapis.com/v1/videos/generations");
			expect(init.method).toBe("POST");
			return Response.json(data, { status });
		});
		expect(await adapter.submit("fixture", draft, "siluet-abc")).toEqual(expected);
		expect(calls).toBe(1);
	}
});

test.each([200, 503])(
	"video status and recovery propagate a depleted shared query window (%i)",
	async (status) => {
		const adapter = createToapisVideo(async () =>
			Response.json(envelope, {
				status,
				headers: {
					"X-RateLimit-Category": "async_query",
					"X-RateLimit-Remaining": "0",
					"X-RateLimit-Reset": "1795306300",
				},
			}),
		);
		for (const id of [null, "task_one"]) {
			expect(await adapter.status(jobCredential, "siluet-abc", id)).toMatchObject({
				queryAfter: 1795306300000,
			});
		}
	},
);

// Keyframe evidence, accessed 2026-11-24:
// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5/generation#asset-review
//   submit-time HTTP 400 error.code invalid_private_assets for credentials in a URL, a URL over
//   2,048 bytes or the same URL as different media types; a failed asset review ends the task
//   `failed` with the reason only in error.message and no video generation fee.
// https://docs.toapis.com/docs/en/api-reference/errors
//   invalid_private_assets also covers undecodable images and unreadable URLs; error.reason is
//   optional ("OpenAI video format and Webhooks do not guarantee a reason") and includes
//   reference_media_unreadable for an unreachable URL, invalid file or unsupported format.
// https://docs.toapis.com/docs/en/api-reference/tasks/video-status
//   lists only error.code and error.message on a failed task.
const keyframeBody = {
	model: "seedance-2-5",
	prompt: "fixture",
	video_operation: "generate",
	duration: 5,
	aspect_ratio: "adaptive",
	resolution: "720p",
	generate_audio: true,
	output_format: "mp4",
	return_last_frame: false,
	disable_nsfw: false,
	image_with_roles: [{ url: "https://frames.example.com/a.png?sig=1", role: "first_frame" }],
} as const;
const textBody = {
	model: "seedance-2-5",
	prompt: "fixture",
	video_operation: "generate",
	duration: 5,
	aspect_ratio: "16:9",
	resolution: "720p",
	generate_audio: true,
	output_format: "mp4",
	return_last_frame: false,
	disable_nsfw: false,
} as const;
// The Flash generation page documents the same unified route as Seedance 2.5.
// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5-flash/generation
const flashBody = { ...textBody, model: "seedance-2-5-flash" } as const;

test("video submission accepts only the exact submitted model and matching business ID", async () => {
	const matching = { ...envelope, model: flashBody.model };
	for (const [result, expected] of [
		[matching, { kind: "accepted", taskId: "task_one" }],
		[{ ...matching, model: textBody.model }, { kind: "unknown" }],
		[{ ...matching, client_business_id: "other" }, { kind: "unknown" }],
	] as const) {
		let posts = 0;
		const adapter = createToapisVideo(async (url, init) => {
			posts++;
			expect(url).toBe("https://api.toapis.com/v1/videos/generations");
			expect(init.method).toBe("POST");
			expect(JSON.parse(String(init.body))).toEqual({
				...flashBody,
				client_business_id: "siluet-abc",
			});
			return Response.json(result);
		});
		expect(await adapter.submit("fixture", flashBody, "siluet-abc")).toEqual(expected);
		expect(posts).toBe(1);
	}
});

test("video status and recovery keep exact model and task correlation", async () => {
	const matching = { ...envelope, model: flashBody.model };
	const read = (result: unknown, taskId: string | null) =>
		createToapisVideo(async (url, init) => {
			expect(url).toBe(`https://api.toapis.com/v1/videos/generations/${taskId ?? "siluet-abc"}`);
			expect(init.method).toBe("GET");
			return Response.json(result);
		}).status(jobCredential, "siluet-abc", taskId, flashBody.model);
	for (const taskId of [null, "task_one"]) {
		expect(await read(matching, taskId)).toMatchObject({
			kind: "observed",
			taskId: "task_one",
		});
		for (const result of [
			{ ...matching, model: textBody.model },
			{ ...matching, client_business_id: "other" },
		]) {
			expect(await read(result, taskId)).toMatchObject({
				kind: "paused",
				reason: "unknown-status",
			});
		}
	}
	expect(await read(matching, "other")).toMatchObject({
		kind: "paused",
		reason: "unknown-status",
	});
});

const privateAssets = {
	success: false,
	error: { code: "invalid_private_assets", type: "invalid_request_error", message: "bad url" },
	request_id: "request-1",
};

test.each([
	["a keyframe body", keyframeBody, privateAssets, { kind: "rejected", reason: "media-input" }],
	["text-to-video", textBody, privateAssets, { kind: "unknown" }],
	[
		"task attributes",
		keyframeBody,
		{ ...privateAssets, id: "task_one", object: "generation.task" },
		{ kind: "unknown" },
	],
	[
		"an unexpected type",
		keyframeBody,
		{ ...privateAssets, error: { ...privateAssets.error, type: "server_error" } },
		{ kind: "unknown" },
	],
	["success true", keyframeBody, { ...privateAssets, success: true }, { kind: "unknown" }],
] as const)("invalid_private_assets on %s", async (_, body, response, expected) => {
	const adapter = createToapisVideo(async () => Response.json(response, { status: 400 }));
	expect(await adapter.submit("fixture", body, "siluet-abc")).toEqual(expected);
});

test.each([
	[
		"reference_media_unreadable",
		{ code: "generation_failed", reason: "reference_media_unreadable", message: "x" },
		"reference_media_unreadable",
	],
	[
		"an unknown reason with a signed URL",
		{
			code: "generation_failed",
			reason: "https://frames.example.com/a.png?sig=secret",
			message: "fetch https://frames.example.com/a.png?sig=secret",
		},
		null,
	],
	[
		"an asynchronous task-type constraint",
		{ code: "InvalidParameter.TaskTypeConstraint", message: "mixed task types" },
		null,
	],
	["no reason", { code: "generation_failed", message: "asset review rejected" }, null],
])("a failed keyframe task with %s", async (_, error, reason) => {
	const adapter = createToapisVideo(async () =>
		Response.json({
			...envelope,
			status: "failed",
			error,
			billing: { status: "refunded", credits: "0", cost_usd: "0" },
		}),
	);
	const observed = await adapter.status(jobCredential, "siluet-abc", "task_one");
	expect(observed).toMatchObject({
		kind: "observed",
		state: "failed",
		failureReason: reason,
		billing: { status: "refunded", credits: "0", usd: "0" },
	});
	expect(JSON.stringify(observed)).not.toContain("secret");
});

test("a reason on a task that has not failed is never recorded", async () => {
	const adapter = createToapisVideo(async () =>
		Response.json({ ...envelope, status: "queued", error: undefined, reason: "x" }),
	);
	expect(await adapter.status(jobCredential, "siluet-abc", "task_one")).toMatchObject({
		kind: "observed",
		state: "waiting",
		failureReason: null,
	});
});

// Source-video edit evidence, accessed 2026-11-24:
// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5/generation
//   video_with_roles items take `url` and role `reference_video`; an edit uses duration -1 and
//   adaptive framing; for an edit "a constraint mismatch returns an error immediately at submit
//   time" with no documented code, so only the codes below are confirmed.
// https://docs.toapis.com/docs/en/api-reference/errors
//   invalid_private_assets covers unreadable URLs and over-limit media; video_edit_parameters_required
//   is a task reason for an invalid edit combination, which Siluet discards like other reasons.
const editBody = {
	model: "seedance-2-5",
	prompt: "fixture",
	video_operation: "edit",
	duration: -1,
	aspect_ratio: "adaptive",
	resolution: "720p",
	generate_audio: true,
	output_format: "mp4",
	return_last_frame: false,
	disable_nsfw: false,
	video_with_roles: [
		{ url: "https://clips.example.com/a.mp4?X-Amz-Signature=secret", role: "reference_video" },
	],
} as const;
const editRefusal = (code: string, extra: object = {}) => ({
	success: false,
	error: { code, type: "invalid_request_error", message: "refused" },
	request_id: "request-1",
	...extra,
});

test.each([
	["invalid_private_assets", editRefusal("invalid_private_assets"), "media-input"],
	["invalid_request", editRefusal("invalid_request"), "validation"],
	["unsupported_value", editRefusal("unsupported_value"), "validation"],
	["content_policy_violation", editRefusal("content_policy_violation"), "filtering"],
	["an undocumented task-type code", editRefusal("InvalidParameter.TaskTypeConstraint"), null],
	["video_edit_parameters_required", editRefusal("video_edit_parameters_required"), null],
	[
		"invalid_private_assets with task attributes",
		editRefusal("invalid_private_assets", { id: "task_one", object: "generation.task" }),
		null,
	],
] as const)("an edit submit refused with %s", async (_, response, reason) => {
	let posts = 0;
	const adapter = createToapisVideo(async (_url, init) => {
		posts++;
		expect(JSON.parse(String(init.body))).toEqual({
			...editBody,
			client_business_id: "siluet-abc",
		});
		return Response.json(response, { status: 400 });
	});
	expect(await adapter.submit("fixture", editBody, "siluet-abc")).toEqual(
		reason ? { kind: "rejected", reason } : { kind: "unknown" },
	);
	expect(posts).toBe(1);
});

test.each([
	["reference_media_unreadable", "reference_media_unreadable"],
	["video_edit_parameters_required", null],
	["InvalidParameter.TaskTypeConstraint", null],
	["https://clips.example.com/a.mp4?X-Amz-Signature=secret", null],
])("a failed edit task with reason %s", async (reason, kept) => {
	const adapter = createToapisVideo(async () =>
		Response.json({
			...envelope,
			status: "failed",
			error: { code: "generation_failed", reason, message: `fetch ${reason}` },
			billing: { status: "settled", credits: "4", cost_usd: "0.02" },
		}),
	);
	const observed = await adapter.status(jobCredential, "siluet-abc", "task_one");
	expect(observed).toMatchObject({
		kind: "observed",
		state: "failed",
		failureReason: kept,
		billing: { status: "settled", credits: "4", usd: "0.02" },
	});
	expect(JSON.stringify(observed)).not.toContain("secret");
	expect(JSON.stringify(observed)).not.toContain("TaskTypeConstraint");
});

// A rate-limited status read (G13e): HTTP 429 is limited; every other temporary failure is not.
test("a ToAPIs video status 429 is limited; other temporary failures are not", async () => {
	const read = (reply: () => Response | Promise<Response>) =>
		createToapisVideo(async () => reply()).status(jobCredential, "siluet-abc", "task_one");
	for (const reply of [
		() => new Response(null, { status: 429 }),
		() =>
			Response.json(
				{ error: { code: "rate_limit_exceeded" } },
				{ status: 429, headers: { "Retry-After": "3" } },
			),
	])
		expect(await read(reply)).toMatchObject({ kind: "temporary", limited: true });
	for (const reply of [
		() => new Response(null, { status: 500 }),
		() => new Response(null, { status: 503 }),
		() => new Response(null, { status: 408 }),
		async (): Promise<Response> => {
			throw new DOMException("The operation timed out.", "TimeoutError");
		},
	]) {
		const observed = await read(reply);
		expect(observed).toMatchObject({ kind: "temporary" });
		expect(observed).not.toHaveProperty("limited");
	}
	// A malformed body is a read pause on this reader, and is not limited either.
	const malformed = await read(() => new Response("{bad", { status: 200 }));
	expect(malformed).toMatchObject({ kind: "paused", reason: "unknown-status" });
	expect(malformed).not.toHaveProperty("limited");
});

test("a failed Mini task drops an unverified reason and signed URL from the observation", async () => {
	const model = "seedance-2-mini";
	const adapter = createToapisVideo(async () =>
		Response.json({
			...envelope,
			model,
			status: "failed",
			error: {
				code: "generation_failed",
				reason: "reference_media_unreadable",
				message: "Could not open https://frames.example.com/one.jpg?sig=secret",
			},
			billing: { status: "refunded", credits: "0", cost_usd: "0" },
		}),
	);
	const observed = await adapter.status(jobCredential, "siluet-abc", "task_one", model);
	expect(observed).toMatchObject({
		kind: "observed",
		state: "failed",
		failureReason: null,
		billing: { status: "refunded", credits: "0", usd: "0" },
	});
	expect(JSON.stringify(observed)).not.toContain("frames.example.com");
});

// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2/generation (2026-12-06)
// Mini uses the unified generation/task path and returns one MP4.
test.each([
	{
		image_with_roles: [
			{ url: "https://refs.example.com/a.png?sig=private", role: "reference_image" },
		],
	},
	{
		video_with_roles: [
			{ url: "http://refs.example.com/a.mov?sig=private", role: "reference_video" },
		],
	},
	{
		video_with_roles: [
			{ url: "http://first.example.com/a.mov?sig=one#start", role: "reference_video" },
			{ url: "https://second.example.com/b.mp4?sig=two#middle", role: "reference_video" },
			{ url: "https://third.example.com/c.mp4?sig=three#end", role: "reference_video" },
		],
	},
])("Mini reference refusals distinguish confirmed from uncertain submissions", async (media) => {
	const model = "seedance-2-mini";
	const body = {
		model,
		prompt: "A quiet pier",
		duration: 10,
		resolution: "720p",
		aspect_ratio: "16:9",
		generate_audio: true,
		disable_nsfw: false,
		return_last_frame: false,
		...media,
	};
	const business = "siluet-abc";
	const invalidAsset = { error: { code: "invalid_private_assets", type: "invalid_request_error" } };
	const matching = { ...envelope, model };
	for (const [status, response, submission] of [
		[200, matching, { kind: "accepted", taskId: "task_one" }],
		[400, invalidAsset, { kind: "rejected", reason: "media-input" }],
		[400, { ...invalidAsset, id: "task_one" }, { kind: "unknown" }],
	] as const) {
		let posts = 0;
		const adapter = createToapisVideo(async (url, init) => {
			if (init.method === "POST") {
				posts++;
				expect(url).toBe("https://api.toapis.com/v1/videos/generations");
				expect(JSON.parse(String(init.body))).toEqual({ ...body, client_business_id: business });
				return Response.json(response, { status });
			}
			expect(url).toBe(`https://api.toapis.com/v1/videos/generations/${business}`);
			return Response.json({
				...matching,
				result: { type: "video", data: [{ url: "https://result.example.com/one.mp4" }] },
			});
		});
		expect(await adapter.submit("fixture", body, business)).toEqual(submission);
		if (submission.kind === "unknown") {
			expect(await adapter.status(jobCredential, business, null, model)).toMatchObject({
				kind: "observed",
				taskId: "task_one",
				resultUrl: "https://result.example.com/one.mp4",
			});
		}
		expect(posts).toBe(1);
	}
});

// G11a Wan 3.0 amendment: the first uncorrelated rows. The acknowledgement and reads below come
// from wan3.0-video's redacted paid check on https://toapis.com. Its task ID and result URL
// are placeholders.
// https://docs.toapis.com/docs/en/api-reference/videos/wan3.0/generation
describe("Wan 3.0's uncorrelated submission and reads", () => {
	const record = wanCheck;
	const body = record.request.body;
	const ack = record.acknowledgement.body;
	const taskId = ack.id;
	const completed = record.reads.at(-1) as (typeof record.reads)[number];
	const completedBody = { ...completed.body, usage: completed.usage, billing: completed.billing };

	test("an acknowledgement carrying task_id must carry the same ID as id", async () => {
		for (const [taskField, expected] of [
			[taskId, { kind: "accepted", taskId }],
			["tsk_vid_other", { kind: "unknown" }],
			[null, { kind: "unknown" }],
		] as const) {
			const adapter = createToapisVideo(async () => Response.json({ ...ack, task_id: taskField }));
			expect(await adapter.submit("fixture", body, null, ["video", "generation.task"])).toEqual(
				expected,
			);
		}
	});

	test("a status read carrying task_id must carry the same ID as id, or it pauses as unknown-status", async () => {
		const read = (taskField: unknown, base: object = record.reads[0].body) =>
			createToapisVideo(async () => Response.json({ ...base, task_id: taskField })).status(
				jobCredential,
				null,
				taskId,
				body.model,
			);
		expect(await read(taskId)).toMatchObject({ kind: "observed", state: "waiting", taskId });
		for (const taskField of ["tsk_vid_other", null, 7])
			expect(await read(taskField)).toMatchObject({ kind: "paused", reason: "unknown-status" });
		// A completed read with a conflicting task_id releases no result link.
		expect(await read("tsk_vid_other", completedBody)).toMatchObject({
			kind: "paused",
			reason: "unknown-status",
		});
		expect(await read("tsk_vid_other", completedBody)).not.toHaveProperty("resultUrl");
	});

	test("other rows still accept only generation.task on submit", async () => {
		const adapter = createToapisVideo(async () =>
			Response.json({ ...envelope, model: flashBody.model, object: "video" }),
		);
		expect(await adapter.submit("fixture", flashBody, "siluet-abc")).toEqual({ kind: "unknown" });
	});

	test("reads only the acknowledged task ID and requires generation.task on every read", async () => {
		const urls: string[] = [];
		let reply: unknown = record.reads[0].body;
		const adapter = createToapisVideo(async (url) => {
			urls.push(url);
			return Response.json(reply);
		});
		expect(await adapter.status(jobCredential, null, taskId, body.model)).toMatchObject({
			kind: "observed",
			state: "waiting",
			taskId,
		});
		reply = { ...record.reads[0].body, object: "video" };
		expect(await adapter.status(jobCredential, null, taskId, body.model)).toMatchObject({
			kind: "paused",
			reason: "unknown-status",
		});
		reply = { ...record.reads[0].body, id: "tsk_vid_other" };
		expect(await adapter.status(jobCredential, null, taskId, body.model)).toMatchObject({
			kind: "paused",
		});
		expect(urls).toEqual(Array(3).fill(`https://api.toapis.com/v1/videos/generations/${taskId}`));
		// Without a task ID or business ID there is nothing to read.
		expect(await adapter.status(jobCredential, null, null, body.model)).toMatchObject({
			kind: "paused",
			reason: "unknown-status",
		});
		expect(urls).toHaveLength(3);
	});

	test("settles the recorded completion: one MP4 item, settled billing kept apart from usage", async () => {
		const adapter = createToapisVideo(async () => Response.json(completedBody));
		const observed = await adapter.status(jobCredential, null, taskId, body.model, {
			container: true,
		});
		expect(observed).toMatchObject({
			kind: "observed",
			state: "completed",
			billing: { status: "settled", credits: "13.16", usd: "0.0658" },
			resultUrl: "https://REDACTED",
		});
		expect(observed).not.toHaveProperty("unsupportedVideoResult");
	});

	test.each([
		["mov", true],
		["MP4", false],
		[" mp4", true],
		["", true],
		[7, true],
		[null, false],
		[undefined, false],
	] as const)("a checked container holds format %p before download: %p", async (format, held) => {
		const item: Record<string, unknown> = { url: "https://cdn.example.net/wan.mp4" };
		if (format !== undefined) item.format = format;
		const adapter = createToapisVideo(async () =>
			Response.json({ ...completedBody, result: { type: "video", data: [item] } }),
		);
		const observed = await adapter.status(jobCredential, null, taskId, body.model, {
			container: true,
		});
		expect("unsupportedVideoResult" in observed).toBe(held);
		// A held result carries no link to download.
		expect(observed).toMatchObject({ resultUrl: held ? null : "https://cdn.example.net/wan.mp4" });
		// A row without a checked container leaves the file to D6.
		const plain = await adapter.status(jobCredential, null, taskId, body.model);
		expect("unsupportedVideoResult" in plain).toBe(false);
	});
});

test("conflicting extension replies leave the submission uncertain", async () => {
	for (const [status, reply] of [
		[200, JSON.stringify({ ...envelope, model_id: "other" })],
		[200, JSON.stringify({ ...envelope, result: { data: [{ task_id: "other" }] } })],
		[200, JSON.stringify(envelope).replace('{"id":', '{"id":"other","id":')],
		[400, '{"error":{"task_id":"task-1"},"error":{"code":"invalid_request"}}'],
	] as const) {
		const video = createToapisVideo(async () => new Response(reply, { status }));
		expect(
			await video.submit(
				"fixture",
				{ model: envelope.model, video_operation: "extend" },
				envelope.client_business_id,
			),
		).toEqual({ kind: "unknown" });
	}
});

test("ordinary HappyWan dispatch cannot request a last frame, even with a single-video issuer", async () => {
	let calls = 0;
	const adapter = createToapisVideo(async () => {
		calls++;
		return Response.json({
			object: "generation.task",
			model: "happywan",
			id: "task_one",
			status: "queued",
		});
	});
	for (const issuer of [undefined, "shared-single-video-v1"] as const) {
		for (const return_last_frame of [true, 1, "false", null]) {
			const reply = await adapter.submit(
				"fixture",
				{ model: "happywan", return_last_frame },
				null,
				undefined,
				undefined,
				undefined,
				issuer,
			);
			expect(reply).toEqual({ kind: "rejected", reason: "validation" });
		}
	}
	expect(calls).toBe(0);
});

test("a HappyWan issuer cannot narrow duplicate detection to top-level task IDs", async () => {
	let calls = 0;
	const adapter = createToapisVideo(async () => {
		calls++;
		return new Response(
			'{"object":"generation.task","model":"happywan","id":"task_one","result":{"data":[{},{"model":"other","model":"happywan"}]}}',
		);
	});
	const body = { model: "happywan", return_last_frame: false };
	const submit = (privacy?: () => boolean) =>
		adapter.submit("fixture", body, null, undefined, undefined, privacy, "shared-single-video-v1");
	expect(await submit()).toEqual({ kind: "unknown" });
	expect(await submit(() => false)).toEqual({ kind: "rejected", reason: "validation" });
	expect(calls).toBe(1);
});

describe("Seedance Ext image references", () => {
	const model = "seedance-2.5-ext";
	const identity = { provider: "toapis", model, taskId: envelope.id } as const;
	const source = "https://img.example.org/image.jpg";
	const body = {
		model,
		prompt: "Wind in the trees",
		reference_images: [source],
		seconds: 6,
		size: "16:9",
		resolution: "720p",
		disable_nsfw: false,
	};
	const business = envelope.client_business_id;
	test("only a consistent task-free private asset refusal identifies reference media", async () => {
		for (const [status, result, expected] of [
			[
				400,
				{ error: { code: "invalid_private_assets" } },
				{ kind: "rejected", reason: "media-input" },
			],
			[400, { error: { code: "invalid_image" } }, { kind: "unknown" }],
			[400, { error: { code: "invalid_image_file" } }, { kind: "unknown" }],
			[400, { id: envelope.id, error: { code: "invalid_private_assets" } }, { kind: "unknown" }],
			[200, { ...envelope, model, model_id: "seedance-2-ext" }, { kind: "unknown" }],
			[200, { ...envelope, model, task_id: "other" }, { kind: "unknown" }],
			[200, { ...envelope, model, object: "video" }, { kind: "unknown" }],
		] as const) {
			const adapter = createToapisVideo(async () => Response.json(result, { status }));
			expect(await adapter.submit("fixture", body, business)).toEqual(expected);
		}
		let calls = 0;
		const adapter = createToapisVideo(async () => {
			calls++;
			return Response.json(envelope);
		});
		for (const invalid of [
			{ ...body, client_business_id: undefined },
			{ ...body, seconds: 0 },
			{ ...body, reference_images: [] },
			{ ...body, aspect_ratio: "16:9" },
		]) {
			expect(await adapter.submit("fixture", invalid, business)).toMatchObject({
				kind: "rejected",
			});
		}
		expect(calls).toBe(0);
	});

	test("a body with clips or sounds but no images is still held to Ext's closed form", async () => {
		const { reference_images: _, ...scalars } = body;
		const clips = [{ url: "http://clips.example.org/1.mp4", role: "reference_video" }];
		const sounds = [{ url: "https://sounds.example.org/1.mp3", role: "reference_audio" }];
		const files = { ...scalars, video_with_roles: clips };
		let calls = 0;
		const adapter = createToapisVideo(async () => {
			calls++;
			return Response.json({ ...envelope, model });
		});
		expect(await adapter.submit("fixture", files, business)).toMatchObject({ kind: "accepted" });
		expect(calls).toBe(1);
		for (const [invalid, id] of [
			[files, null],
			[{ ...files, callback_url: "https://me.example.org" }, business],
			[{ ...files, model: "seedance-2-ext" }, business],
			[{ ...files, seconds: 15 }, business],
			[{ ...files, reference_images: [] }, business],
			[{ ...files, video_with_roles: [{ ...clips[0], role: "first_frame" }] }, business],
			[{ ...files, audio_with_roles: [{ ...sounds[0], url: clips[0].url }] }, business],
			[{ ...scalars, audio_with_roles: sounds }, business],
		] as const)
			expect(await adapter.submit("fixture", invalid, id)).toEqual({
				kind: "rejected",
				reason: "validation",
			});
		expect(calls).toBe(1);
	});

	const clip = { url: "https://cdn.example.net/clip.mp4" };
	const video = { type: "video", data: [clip] };
	const read = (result: unknown, guard = true, lookup = false) =>
		createToapisVideo(async () => Response.json({ ...envelope, model, result })).status(
			jobCredential,
			business,
			lookup ? null : envelope.id,
			model,
			{
				strictMp4: "single-clip-frame",
				requireUniqueLookup: true,
				distinctOutput: guard
					? (value) => typeof value === "string" && URL.canParse(value) && value !== source
					: undefined,
			},
		);
	test.each([
		["no comparison proof", video, false],
		["extra frame", { ...video, last_frame_url: source }, true],
		["extra alternate frame", { ...video, fallback_last_frame_url: null }, true],
		["ambiguous clips", { ...video, data: [clip, { ...clip, task_id: "other" }] }, true],
		["failed result", { ...video, success: false }, true],
		["invalid media role", { ...video, role: "input" }, true],
	] as const)("keeps billing alone for %s", async (_, result, guard) => {
		const reply = await read(result, guard, true);
		expect(reply).toMatchObject({
			unsupportedVideoResult: true,
			resultUrl: null,
			fallback: null,
			billing: { status: "pending" },
		});
		expect(matchesBillingOnly(reply, identity)).toBe(true);
		expect(observedResultLinks(reply, identity) ?? []).toBeEmpty();
	});
	test("an unusable alternate does not hide a distinct primary", async () => {
		const reply = await read({ ...video, data: [{ ...clip, fallback_url: "/bad" }] });
		expect(reply).toMatchObject({ resultUrl: clip.url, fallback: null });
		expect(observedResultLinks(reply, identity)).toEqual([
			{ position: 1, role: "primary", state: "available", url: clip.url },
		]);
	});
	test("local format refusal keeps the distinct primary and excludes an echoed alternate", async () => {
		const reply = await read({
			...video,
			data: [{ ...clip, fallback_url: source, format: "mov" }],
		});
		expect(reply).toMatchObject({ unsupportedVideoResult: true, resultUrl: null, fallback: null });
		expect(observedResultLinks(reply, identity)).toEqual([
			{ position: 1, role: "primary", state: "available", url: clip.url },
		]);
	});
});
