import { describe, expect, test } from "bun:test";
import { maxImageResponseBytes } from "../image-job";
import { createToapisImage } from "./image";

const request = {
	method: "POST",
	url: "https://api.toapis.com/v1/images/generations",
	body: {
		model: "doubao-seedream-5-5",
		prompt: "Two paper kites in an open field",
		size: "1K",
		disable_nsfw: false,
		metadata: { background: "auto", output_format: "png", watermark: false },
	},
} as const;
const key = "toapis-fixture-key";
const jobCredential = { key, origin: "https://api.toapis.com" } as const;
const taskId = "tsk_img_local_sample";

test("an old image Review cannot submit, and a redirect never sends a second request", async () => {
	const legacyUrl = "https://toapis.com/v1/images/generations";
	const calls: string[] = [];
	const image = createToapisImage(async (url, init) => {
		calls.push(`${init.method} ${url} ${init.redirect}`);
		return Response.redirect(legacyUrl, 307);
	});
	// A persisted request from before the host changed.
	const old = JSON.parse(JSON.stringify({ ...request, url: legacyUrl }));
	expect(await image.submit(key, old)).toEqual({ kind: "unknown" });
	expect(calls).toEqual([]);
	expect(await image.submit(key, request)).toEqual({ kind: "unknown" });
	expect(calls).toEqual([`POST ${request.url} error`]);
});

test("ToAPIs POST preserves the approved route flag and records the id", async () => {
	const image = createToapisImage(async (url, init) => {
		expect(url).toBe(request.url);
		expect(init).toMatchObject({
			method: "POST",
			body: JSON.stringify(request.body),
			redirect: "error",
		});
		expect(new Headers(init.headers).get("Authorization")).toBe("Bearer toapis-fixture-key");
		return Response.json({ id: taskId, object: "generation.task", status: "pending" });
	});
	expect(await image.submit(key, request)).toEqual({ kind: "accepted", taskId });
});

test("ToAPIs treats documented errors separately from transport or upstream uncertainty", async () => {
	for (const [code, reason] of [
		["invalid_request", "validation"],
		["invalid_image", "validation"],
		["invalid_image_file", "validation"],
		["invalid_private_assets", "validation"],
		["insufficient_user_quota", "quota"],
		["prompt_blocked", "filtering"],
		["do_request_failed", null],
		["pre_consume_token_quota_failed", null],
	] as const) {
		const image = createToapisImage(async () =>
			Response.json({ error: { code, message: "private response" } }, { status: 400 }),
		);
		expect(await image.submit(key, request)).toEqual(
			reason ? { kind: "rejected", reason } : { kind: "unknown" },
		);
	}
	const unavailable = createToapisImage(async () => {
		throw new Error("sensitive network diagnostics");
	});
	expect(await unavailable.submit(key, request)).toEqual({ kind: "unknown" });
});

test.each(["invalid_request", "invalid_image_file"])(
	"ToAPIs keeps timeout, rate-limit, upstream and contradictory %s responses uncertain",
	async (code) => {
		const error = { code };
		for (const [status, body] of [
			[408, { error }],
			[429, { error }],
			[503, { error }],
			[400, { error, id: taskId }],
			[400, { error, id: "invalid/id" }],
			[400, { error, id: "" }],
			[400, { error, id: 42 }],
			[400, { error, id: null }],
			[400, { error, success: true }],
			[400, { error, object: "generation.task" }],
			[400, { error, status: "pending" }],
			[200, { id: taskId, success: false }],
			[200, { id: taskId, error }],
		] as const) {
			const image = createToapisImage(async () => Response.json(body, { status }));
			expect(await image.submit(key, request)).toEqual({ kind: "unknown" });
		}
		const timedOut = createToapisImage(async () => {
			throw new DOMException("private request details", "TimeoutError");
		});
		expect(await timedOut.submit(key, request)).toEqual({ kind: "unknown" });
	},
);

const muse = {
	...request,
	body: {
		model: "muse-image",
		prompt: request.body.prompt,
		size: "1:1",
		n: 1,
		disable_nsfw: false,
	},
};
const museTask = { id: taskId, model: muse.body.model, object: "generation.task" };
const museResult = { url: "https://cdn.example.org/test.png" };
const completedMuse = {
	...museTask,
	status: "completed",
	result: { type: "image", data: [museResult] },
};
const readMuse = (body: unknown, status = 200) =>
	createToapisImage(async () =>
		body === undefined ? new Response(null, { status }) : Response.json(body, { status }),
	).status(jobCredential, taskId, undefined, "muse-image");

test.each(["muse-image", "muse-image-2"])(
	"%s cannot claim the other Muse task or charge",
	async (model) => {
		const other = model === "muse-image" ? "muse-image-2" : "muse-image";
		const submitted = { ...muse, body: { ...muse.body, model } };
		const exact = {
			...completedMuse,
			model,
			billing: { status: "settled", credits: "5", cost_usd: "0.025" },
		};
		const valid = createToapisImage(async () => Response.json(exact));
		expect(await valid.submit(key, submitted)).toEqual({ kind: "accepted", taskId });
		expect(await valid.status(jobCredential, taskId, undefined, model)).toMatchObject({
			kind: "observed",
			resultUrl: museResult.url,
			billing: { status: "settled" },
		});
		for (const body of [
			JSON.stringify({ ...exact, model: other }),
			`{"model":"${other}",${JSON.stringify(exact).slice(1)}`,
			JSON.stringify({ ...exact, result: { ...exact.result, task_id: "other" } }),
			JSON.stringify({
				...exact,
				result: { ...exact.result, data: [{ ...museResult, task_id: "other" }] },
			}),
			JSON.stringify({ ...exact, model_id: other }),
			JSON.stringify({ ...exact, billing: { ...exact.billing, task_id: "other" } }),
			JSON.stringify({
				...exact,
				result: { ...exact.result, data: [{ ...museResult, model: other }] },
			}),
		]) {
			const image = createToapisImage(async () => new Response(body));
			expect(await image.submit(key, submitted)).toEqual({ kind: "unknown" });
			expect(await image.status(jobCredential, taskId, undefined, model)).toEqual({
				kind: "paused",
				reason: "unknown-status",
				retryAfter: null,
			});
		}
	},
);

test.each([
	["missing ID", { id: undefined, task_id: taskId }],
	["invalid ID", { id: "../other" }],
	["missing object", { object: undefined }],
	["wrong object", { object: "image" }],
	["missing model", { model: undefined }],
	["wrong model", { model: "muse-image-preview" }],
	["conflicting task ID", { task_id: "other" }],
	["negative success flag", { success: false }],
	["malformed success flag", { success: "true" }],
] as const)("Muse keeps %s uncertain on submit and pauses on status", async (_, change) => {
	const image = createToapisImage(async () => Response.json({ ...museTask, ...change }));
	expect(await image.submit(key, muse)).toEqual({ kind: "unknown" });
	expect(await readMuse({ ...completedMuse, ...change })).toEqual({
		kind: "paused",
		reason: "unknown-status",
		retryAfter: null,
	});
});

const submitMuse = (body: unknown, status = 200) =>
	createToapisImage(async () => Response.json(body, { status })).submit(key, muse);

test("Muse only treats a request error without task fields as a refusal", async () => {
	const error = { code: "invalid_params" };
	for (const change of [
		{ model: muse.body.model },
		{ object: "image" },
		{ result: {} },
		{ error: { ...error, id: taskId } },
	])
		expect(await submitMuse({ error, ...change })).toEqual({ kind: "unknown" });
	expect(await submitMuse({ success: false, error })).toEqual({
		kind: "rejected",
		reason: "validation",
	});
	const refusal = { ...error, type: "invalid_request_error", message: "Invalid size", param: null };
	expect(await submitMuse({ error: refusal, request_id: "req_1" }, 400)).toEqual({
		kind: "rejected",
		reason: "validation",
	});
});

test("Muse treats structured fields in request errors as uncertain", async () => {
	const hidden = { task_id: taskId };
	const error = { code: "invalid_params" };
	for (const body of [
		{ error: { ...error, param: hidden } },
		{ error: { ...error, type: hidden } },
		{ error: { ...error, message: [hidden] } },
		{ error, message: hidden },
		{ error, request_id: hidden },
	])
		expect(await submitMuse(body, 400)).toEqual({ kind: "unknown" });
});

test.each([401, 403])(
	"Muse recognizes HTTP %i with an empty or message-only refusal",
	async (status) => {
		const auth = { kind: "rejected", reason: "authorization" } as const;
		for (const body of [null, ""]) {
			const unauthorized = createToapisImage(async () => new Response(body, { status }));
			expect(await unauthorized.submit(key, muse)).toEqual(auth);
		}
		expect(await submitMuse({ message: "Unauthorized" }, status)).toEqual(auth);
		expect(await submitMuse({ message: "Unauthorized", error: null }, status)).toEqual(auth);
		expect(await submitMuse({ message: "Unauthorized", task_id: taskId }, status)).toEqual({
			kind: "unknown",
		});
	},
);

test.each(["oversized", "malformed", "interrupted"])(
	"Muse keeps the outcome uncertain on %s HTTP error replies",
	async (kind) => {
		const image = (status: number) =>
			createToapisImage(async () => {
				if (kind === "oversized")
					return Response.json(
						{ ...museTask, message: "x".repeat(maxImageResponseBytes) },
						{ status },
					);
				if (kind === "malformed") return new Response('{"task_id":"other",', { status });
				return new Response(
					new ReadableStream({
						start(controller) {
							controller.error(new Error("lost reply"));
						},
					}),
					{ status },
				);
			});
		expect(await image(401).submit(key, muse)).toEqual({ kind: "unknown" });
		expect(await image(429).status(jobCredential, taskId, undefined, "muse-image")).toMatchObject({
			kind: "temporary",
			limited: true,
		});
		for (const status of [403, 404, 410])
			expect(await image(status).status(jobCredential, taskId, undefined, "muse-image")).toEqual({
				kind: "paused",
				reason: "unknown-status",
				retryAfter: null,
			});
	},
);

test("Muse keeps a task array uncertain even on HTTP 401", async () => {
	expect(await submitMuse([{ task_id: taskId }], 401)).toEqual({ kind: "unknown" });
});

test.each([
	[401, "authorization", [{ task_id: "other" }]],
	[403, "authorization", { error: { code: "access_denied", param: { task_id: "other" } } }],
	[404, "missing-task", { error: { code: "task_not_found" }, request_id: { id: "other" } }],
] as const)(
	"Muse trusts HTTP %i only for task-free status errors",
	async (status, reason, mixed) => {
		for (const body of [
			undefined,
			{ message: "Unavailable" },
			{ message: "Unavailable", error: null },
		])
			expect(await readMuse(body, status)).toEqual({ kind: "paused", reason, retryAfter: null });
		expect(await readMuse(mixed, status)).toEqual({
			kind: "paused",
			reason: "unknown-status",
			retryAfter: null,
		});
	},
);

test.each([
	["missing type", { data: [museResult] }],
	["wrong type", { type: "video", data: [museResult] }],
	["missing data", { type: "image" }],
	["no items", { type: "image", data: [], failed_images: [{}] }],
	["two images", { type: "image", data: [museResult, museResult] }],
	["malformed extra item", { type: "image", data: [museResult, null] }],
] as const)("Muse holds a completed result with %s", async (_, result) => {
	expect(await readMuse({ ...completedMuse, result })).toMatchObject({
		kind: "observed",
		state: "completed",
		unsupportedImageResult: true,
		resultUrl: null,
	});
});

test("Muse distinguishes a request error from a task without its expected identity", async () => {
	for (const [body, reason] of [
		[{ error: { code: 401, type: "authentication_error" } }, "authorization"],
		[{ success: false, error: { code: "access_denied" } }, "authorization"],
		[{ error: { code: 404, type: "not_found_error" } }, "missing-task"],
		[{ error: { code: "task_not_exist" } }, "missing-task"],
	] as const) {
		expect(await readMuse(body)).toEqual({ kind: "paused", reason, retryAfter: null });
	}
	const error = { code: "task_not_found" };
	expect(await readMuse(completedMuse, 429)).toMatchObject({
		kind: "paused",
		reason: "unknown-status",
		limited: true,
	});
	for (const body of [
		{ ...completedMuse, id: "another-task" },
		{ ...museTask, status: "in_progress", error },
		{ error, id: "another-task" },
		{ error, task_id: taskId },
		{ error, status: "failed" },
		{ error, request_id: { id: "different" } },
		{ error, success: true },
		{ error: { ...error, task_id: "another-task" } },
		{ error: { code: "unknown" } },
	]) {
		expect(await readMuse(body)).toEqual({
			kind: "paused",
			reason: "unknown-status",
			retryAfter: null,
		});
	}
});

test("ToAPIs preserves exact decimal settlement and expiry without retaining response details", async () => {
	const credits = "100.0000000001";
	const url = "https://cdn.example.org/generated/locally-created.jpg?sig=fixture";
	const image = createToapisImage(async (endpoint) => {
		expect(endpoint).toBe(`${request.url}/${taskId}`);
		return Response.json({
			id: taskId,
			status: "completed",
			expires_at: 1_799_900_000,
			result: { type: "image", data: [{ url }] },
			billing: { status: "settled", credits, cost_usd: "0.50000000005" },
			usage: { charge_type: "per_image", results: 1 },
			metadata: { echoedPrompt: "don't retain" },
		});
	});
	expect(await image.status(jobCredential, taskId)).toEqual({
		kind: "observed",
		state: "completed",
		billing: { status: "settled", credits, usd: "0.50000000005" },
		resultUrl: url,
		expiresAt: 1_799_900_000_000,
		failureReason: null,
		retryAfter: null,
	});
});

test("ToAPIs recognizes pending without a charge and failed with a confirmed refund", async () => {
	for (const [body, expected] of [
		[
			{ status: "pending", billing: { status: "pending", credits: "123" } },
			{
				state: "waiting",
				billing: { status: "unknown" },
			},
		],
		[
			{
				status: "failed",
				error: { message: "private response" },
				billing: {
					status: "refunded",
					credits: "0",
					cost_usd: "0",
				},
			},
			{
				state: "failed",
				billing: { status: "refunded", credits: "0", usd: "0" },
			},
		],
	] as const) {
		const image = createToapisImage(async () => Response.json({ id: taskId, ...body }));
		expect(await image.status(jobCredential, taskId)).toMatchObject({
			kind: "observed",
			...expected,
		});
	}
});

test("ToAPIs exposes only the bounded reason from a matching failed task", async () => {
	const error = {
		code: "generation_failed",
		reason: "reference_media_unreadable",
		input_media_errors: [{ message: "https://ref.example.net/private.png?sig=private" }],
	};
	const failed = createToapisImage(async () =>
		Response.json({ id: taskId, status: "failed", error }),
	);
	expect(await failed.status(jobCredential, taskId)).toEqual({
		kind: "observed",
		state: "failed",
		failureReason: "reference_media_unreadable",
		billing: { status: "unknown" },
		resultUrl: null,
		expiresAt: null,
		retryAfter: null,
	});
	const unrelated = createToapisImage(async () =>
		Response.json({ id: "different-task", status: "failed", error }),
	);
	expect(await unrelated.status(jobCredential, taskId)).toEqual({
		kind: "temporary",
		retryAfter: null,
	});
	const running = createToapisImage(async () =>
		Response.json({ id: taskId, status: "in_progress", error }),
	);
	expect(await running.status(jobCredential, taskId)).toEqual({
		kind: "temporary",
		retryAfter: null,
	});
});

test("only the async submit limiter without acceptance evidence is retryable", async () => {
	const body = { error: { code: "rate_limit_exceeded" } };
	const submit = (category: string, extra: object) =>
		createToapisImage(async () =>
			Response.json(
				{ ...body, ...extra },
				{ status: 429, headers: { "X-RateLimit-Category": category } },
			),
		).submit(key, request);
	expect(await submit("async_submit", {})).toEqual({ kind: "throttled", retryAfter: null });
	expect(await submit("async_query", {})).toEqual({ kind: "unknown" });
	expect(await submit("async_submit", { task_id: taskId })).toEqual({ kind: "unknown" });
});

// A rate-limited status read (G13e): HTTP 429 is limited; every other temporary failure is not.
test("a ToAPIs image status 429 is limited; other temporary failures are not", async () => {
	const read = (reply: () => Response | Promise<Response>) =>
		createToapisImage(async () => reply()).status(jobCredential, taskId);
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
		() => new Response("{bad", { status: 200 }),
		async (): Promise<Response> => {
			throw new DOMException("The operation timed out.", "TimeoutError");
		},
	]) {
		const observed = await read(reply);
		expect(observed).toMatchObject({ kind: "temporary" });
		expect(observed).not.toHaveProperty("limited");
	}
});

test("ToAPIs holds multiple completed images and keeps a failed image's settlement", async () => {
	const status = (result: object) =>
		createToapisImage(async () =>
			Response.json({
				id: taskId,
				status: "completed",
				result,
				expires_at: 1700000000,
				billing: { status: "settled", credits: "2", cost_usd: "0.01" },
			}),
		).status(jobCredential, taskId);
	const url = "https://cdn.example.org/test.png";
	expect(await status({ data: [{ url }, { url }] })).toMatchObject({
		state: "completed",
		multipleImageResult: true,
		resultUrl: null,
		expiresAt: 1700000000000,
	});
	const empty = await status({
		data: [],
		failed_images: [{ image_index: 0, error: "private diagnostic" }],
	});
	expect(empty).toMatchObject({
		state: "failed",
		failureReason: null,
		resultUrl: null,
		expiresAt: null,
		billing: { status: "settled", credits: "2", usd: "0.01" },
	});
	expect(JSON.stringify(empty)).not.toContain("private diagnostic");
	expect(await status({ data: [] })).toMatchObject({ state: "completed", resultUrl: null });
});

describe("an ordered set's result (multi-output image sets spec, T2)", () => {
	const setTask = "toapis-image-set-fixture";
	const read = (result: unknown, set: { count: number; indexed: boolean }, status = "completed") =>
		createToapisImage(async () =>
			Response.json({
				id: setTask,
				status,
				result,
				expires_at: 1_800_000_000,
				billing: { status: "settled", credits: "2", cost_usd: "0.01" },
			}),
		).status(jobCredential, setTask, set);
	const url = (name: string) => `https://cdn.example.org/${name}.png?sig=private`;
	const h3 = { count: 4, indexed: true };
	const official = { count: 3, indexed: false };

	test("H3 places each image at image_index + 1 and each failure at its own position", async () => {
		const observed = await read(
			{
				type: "image",
				data: [
					{ url: url("c"), image_index: 2 },
					{ url: url("a"), image_index: 0 },
				],
				failed_images: [{ image_index: 1, error: "private diagnostic" }],
			},
			h3,
		);
		expect(observed).toMatchObject({
			kind: "observed",
			state: "completed",
			resultUrl: null,
			expiresAt: 1_800_000_000_000,
			resultSet: [{ url: url("a") }, { failed: true }, { url: url("c") }],
		});
		expect(observed).not.toHaveProperty("multipleImageResult");
		expect(JSON.stringify(observed)).not.toContain("private diagnostic");
	});

	test("H3 with no image and a failure at every position records each failure, not a failed task", async () => {
		const observed = await read(
			{
				data: [],
				failed_images: [0, 1, 2, 3].map((image_index) => ({ image_index, error: "private" })),
			},
			h3,
		);
		expect(observed).toMatchObject({
			state: "completed",
			resultSet: [{ failed: true }, { failed: true }, { failed: true }, { failed: true }],
			billing: { status: "settled", credits: "2", usd: "0.01" },
		});
	});

	test.each([
		[
			"more entries than requested",
			{ data: [0, 1, 2, 3, 4].map((i) => ({ url: url(`${i}`), image_index: i })) },
		],
		[
			"a duplicated image_index",
			{
				data: [
					{ url: url("a"), image_index: 1 },
					{ url: url("b"), image_index: 1 },
				],
			},
		],
		[
			"an image_index also among the failures",
			{ data: [{ url: url("a"), image_index: 0 }], failed_images: [{ image_index: 0 }] },
		],
		["an image_index outside 0…N−1", { data: [{ url: url("a"), image_index: 4 }] }],
		["a missing image_index", { data: [{ url: url("a") }] }],
		["a fractional image_index", { data: [{ url: url("a"), image_index: 0.5 }] }],
		[
			"a failure without its index",
			{ data: [{ url: url("a"), image_index: 0 }], failed_images: [{ error: "x" }] },
		],
		["a non-image result", { type: "video", data: [{ url: url("a"), image_index: 0 }] }],
		["an entry that is not an object", { data: [url("a")] }],
		["data that is not an array", { data: { url: url("a") } }],
	])("H3 holds the whole result for %s", async (_label, result) => {
		const observed = await read(result, h3);
		expect(observed).toMatchObject({
			state: "completed",
			unsupportedImageSet: true,
			resultUrl: null,
		});
		expect(observed).not.toHaveProperty("resultSet");
	});

	test("the Official IDs keep delivery order, accept a short delivery and keep an unusable link's position", async () => {
		expect(
			await read(
				{ type: "image", data: [{ url: url("z") }, { url: "http://insecure.example/x" }] },
				official,
			),
		).toMatchObject({
			state: "completed",
			resultSet: [{ url: url("z") }, { url: null }],
		});
		for (const result of [
			{ data: [0, 1, 2, 3].map((i) => ({ url: url(`${i}`) })) },
			{ type: "video", data: [{ url: url("a") }] },
			{ data: [null] },
		])
			expect(await read(result, official)).toMatchObject({ unsupportedImageSet: true });
	});

	test("a completed set with neither an image nor an H3 failure is held, and a failed task stays failed", async () => {
		for (const set of [official, h3])
			for (const result of [{ data: [] }, { type: "image", data: [], failed_images: [] }]) {
				const empty = await read(result, set);
				expect(empty).toMatchObject({
					state: "completed",
					unsupportedImageSet: true,
					resultUrl: null,
				});
				expect(empty).not.toHaveProperty("resultSet");
			}
		expect(await read(undefined, h3, "failed")).toMatchObject({ state: "failed" });
		expect(await read(undefined, h3, "failed")).not.toHaveProperty("resultSet");
		// The single-image `failed_images` fallback never applies to a set: only H3 documents the
		// field, and an indexed set reads it by position.
		const unread = await read({ data: [], failed_images: [{ image_index: 0 }] }, official);
		expect(unread).toMatchObject({ state: "completed", resultUrl: null });
		expect(unread).not.toHaveProperty("resultSet");
	});
});

describe("Seedream task identity", () => {
	const model = "doubao-seedream-5-0-lite";
	const another = "doubao-seedream-5-0";
	const url = "https://cdn.example.org/set.png";
	const completed = { id: taskId, status: "completed", result: { data: [{ url }] } };
	const paused = { kind: "paused", reason: "unknown-status", retryAfter: null } as const;

	test.each([
		{ ...completed, model, model_id: null },
		{ ...completed, result: { model: another, data: [{ url }] } },
		{ ...completed, result: { data: [], failed_images: [{ model: another }] } },
		{ ...completed, result: { data: [{ model_id: another, url }] } },
		{ id: taskId, status: "in_progress", model: another },
		{
			id: taskId,
			status: "failed",
			model_id: another,
			billing: { status: "refunded", credits: 0, cost_usd: 0 },
		},
	])("a conflicting model pauses single-image status (%j)", async (body) => {
		const image = createToapisImage(async () => Response.json(body));
		expect(await image.status(jobCredential, taskId, undefined, model)).toEqual(paused);
	});

	test("5.0 cannot claim a task acknowledged as Lite, even with a second model field", async () => {
		const submitted = { ...request, body: { ...request.body, model: another } };
		for (const identity of [
			`"model":"${model}"`,
			`"model_id":"${model}"`,
			`"model":"${model}","model":"${another}"`,
		]) {
			const image = createToapisImage(async () => new Response(`{"id":"${taskId}",${identity}}`));
			expect(await image.submit(key, submitted)).toEqual({ kind: "unknown" });
		}
	});

	test("a conflicting later set member stops the whole observation", async () => {
		const result = { data: [{ url }, { url, model: another }] };
		const image = createToapisImage(async () => Response.json({ ...completed, model, result }));
		expect(await image.status(jobCredential, taskId, { count: 3, indexed: false }, model)).toEqual(
			paused,
		);
	});

	test("a last matching echo cannot mask a duplicate model or result", async () => {
		const read = (fields: string) =>
			createToapisImage(
				async () => new Response(`{"id":"${taskId}","status":"completed",${fields}}`),
			).status(jobCredential, taskId, undefined, model);
		for (const fields of [
			`"model":"${another}","mo\\u0064el":"${model}"`,
			`"model_id":"${another}","model_id":"${model}"`,
			`"result":{"model":"${another}"},"result":{}`,
			`"result":{"data":[{"model_id":"${another}","model_id":"${model}"}]}`,
		])
			expect(await read(fields)).toEqual(paused);
		expect(await read(`"metadata":{"unused":1,"unused":2},"model":"${model}"`)).toMatchObject({
			kind: "observed",
			state: "completed",
		});
	});
});
