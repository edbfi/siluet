import { expect, test } from "bun:test";
import { createPoyoImage } from "./image";

const request = {
	method: "POST",
	url: "https://api.poyo.ai/api/generate/submit",
	body: {
		model: "seedream-5.5",
		input: {
			prompt: "A red bicycle against a white wall",
			size: "4:3",
			resolution: "1K",
			background: "opaque",
			output_format: "png",
			enable_safety_checker: false,
		},
	},
} as const;
const key = "poyo-fixture-key";
const taskId = "task-unified-1770080122-sample1";

test("Poyo POST uses the approved JSON and records the valid acknowledgement", async () => {
	const image = createPoyoImage(async (url, init) => {
		expect(url).toBe(request.url);
		expect(init).toMatchObject({
			method: "POST",
			body: JSON.stringify(request.body),
			redirect: "error",
		});
		expect(new Headers(init.headers).get("Authorization")).toBe("Bearer poyo-fixture-key");
		return Response.json({ code: 200, data: { task_id: taskId, status: "not_started" } });
	});
	expect(await image.submit(key, request)).toEqual({ kind: "accepted", taskId });
});

test("Poyo distinguishes business validation and quota rejection from an unknown submission", async () => {
	for (const [code, type, reason] of [
		[400, "invalid_request_error", "validation"],
		[400, "file_format_error", "validation"],
		[400, "content_moderation_error", "filtering"],
		[402, "insufficient_credits_error", "quota"],
	] as const) {
		const image = createPoyoImage(async () =>
			Response.json({ code, error: { type, message: "secret query and prompt" } }),
		);
		expect(await image.submit(key, request)).toEqual({ kind: "rejected", reason });
	}
	for (const body of [
		{ code: 200, data: { task_id: "../../unsafe" } },
		{ code: 400, error: { type: "upstream_error" } },
		{ code: 200, data: { status: "not_started" } },
	]) {
		const image = createPoyoImage(async () => Response.json(body));
		expect(await image.submit(key, request)).toEqual({ kind: "unknown" });
	}
	const upstream = createPoyoImage(async () =>
		Response.json({ code: 400, error: { type: "validation_error" } }, { status: 502 }),
	);
	expect(await upstream.submit(key, request)).toEqual({ kind: "unknown" });
});

test("a permission_denied_error 403 is a per-job permission refusal; a plain 403 stays authorization", async () => {
	const refused = createPoyoImage(async () =>
		Response.json(
			{ code: 403, error: { type: "permission_denied_error", message: "model not enabled" } },
			{ status: 403 },
		),
	);
	expect(await refused.submit(key, request)).toEqual({ kind: "rejected", reason: "permission" });
	const plain = createPoyoImage(async () => new Response(null, { status: 403 }));
	expect(await plain.submit(key, request)).toEqual({ kind: "rejected", reason: "authorization" });
	const unauthorized = createPoyoImage(async () =>
		Response.json({ code: 401, error: { type: "authentication_error" } }, { status: 401 }),
	);
	expect(await unauthorized.submit(key, request)).toEqual({
		kind: "rejected",
		reason: "authorization",
	});
});

test("Poyo keeps a file-format error with any task-ID field uncertain", async () => {
	for (const id of [taskId, "invalid/id", "", 42, null]) {
		const image = createPoyoImage(async () =>
			Response.json({ code: 400, data: { task_id: id }, error: { type: "file_format_error" } }),
		);
		expect(await image.submit(key, request)).toEqual({ kind: "unknown" });
	}
});

test("Poyo reads only image entries and separates task credits and wallet credits", async () => {
	const resultUrl = "https://media.example.net/pink-tile.png?signature=sample";
	const image = createPoyoImage(async (url) => {
		if (url.endsWith("/user/balance"))
			return Response.json({
				code: 200,
				data: { credits_amount: 90.25, email: "private@example.net" },
			});
		expect(url).toBe(`https://api.poyo.ai/api/generate/status/${taskId}`);
		return Response.json({
			code: 200,
			data: {
				task_id: taskId,
				status: "finished",
				credits_amount: 2.25,
				files: [
					{ file_type: "audio", file_url: "https://media.example.net/a.ogg" },
					{
						file_type: "image",
						file_url: resultUrl,
					},
				],
			},
		});
	});
	expect(await image.balance(key)).toBe("90.25");
	expect(await image.status(key, taskId)).toMatchObject({
		kind: "observed",
		state: "completed",
		billing: { status: "reported", credits: "2.25" },
		resultUrl,
	});
});

test("a completed Poyo.ai image result with more than one image is flagged and gives no link", async () => {
	const files = [
		{ file_type: "image", file_url: "https://media.example.net/first.png?signature=one" },
		{ file_type: "image", file_url: "https://media.example.net/second.png?signature=two" },
	];
	const image = createPoyoImage(async () =>
		Response.json({ code: 200, data: { task_id: taskId, status: "finished", files } }),
	);
	const observed = await image.status(key, taskId);
	expect(observed).toMatchObject({
		kind: "observed",
		state: "completed",
		resultUrl: null,
		multipleImageResult: true,
	});
	expect(JSON.stringify(observed)).not.toContain("signature");
	// One image among other files is still the result, and a running task is never flagged.
	const running = createPoyoImage(async () =>
		Response.json({ code: 200, data: { task_id: taskId, status: "running", files } }),
	);
	expect(await running.status(key, taskId)).not.toHaveProperty("multipleImageResult");
});

test("Poyo pauses missing or unknown tasks and retries upstream status errors", async () => {
	for (const [status, code, reason] of [
		[404, 200, "missing-task"],
		[200, 404, "missing-task"],
		[200, 403, "authorization"],
	] as const) {
		const image = createPoyoImage(async () => Response.json({ code, error: {} }, { status }));
		expect(await image.status(key, taskId)).toMatchObject({ kind: "paused", reason });
	}
	const image = createPoyoImage(async () =>
		Response.json({ code: 200, data: { task_id: taskId, status: "private-provider-status" } }),
	);
	expect(await image.status(key, taskId)).toMatchObject({
		kind: "paused",
		reason: "unknown-status",
	});
	const unavailable = createPoyoImage(
		async () => new Response(null, { status: 503, headers: { "Retry-After": "25" } }),
	);
	expect(await unavailable.status(key, taskId)).toMatchObject({
		kind: "temporary",
		retryAfter: "25",
	});
	// The shared reader treats an error beside a success code as a temporary read failure.
	const contradictory = createPoyoImage(async () =>
		Response.json({
			code: 200,
			data: { task_id: taskId, status: "finished" },
			error: { type: "upstream_error" },
		}),
	);
	expect(await contradictory.status(key, taskId)).toMatchObject({ kind: "temporary" });
});

// https://docs.poyo.ai/#10-rate-limits-concurrency
test("only a consistent submit-limiter rejection authorizes a Poyo retry", async () => {
	const error = { type: "rate_limit_error", message: "fixture limiter" };
	const submit = (status: number, body: object) =>
		createPoyoImage(async () =>
			Response.json(body, { status, headers: { "retry-after": "12" } }),
		).submit(key, request);
	expect(await submit(429, { code: 429, error })).toEqual({ kind: "throttled", retryAfter: "12" });
	for (const extra of [
		{ success: true },
		{ task_id: taskId },
		{ data: { task_id: taskId } },
		{ data: { status: "running" } },
		{ error: { ...error, task_id: taskId } },
	])
		expect(await submit(429, { code: 429, error, ...extra })).toEqual({ kind: "unknown" });
	expect(await submit(503, { code: 429, error })).toEqual({ kind: "unknown" });
});

test("the shared Poyo status reader keeps the image result rules, and a 403 refusal is per job", async () => {
	const url = "https://media.example.org/one.png";
	const image = createPoyoImage(async () =>
		Response.json({
			code: 200,
			data: {
				task_id: "img_1",
				status: "finished",
				credits_amount: 2,
				files: [
					{ file_type: "image", file_url: url },
					{ file_type: "video", file_url: url },
				],
			},
		}),
	);
	const observation = await image.status("fixture", "img_1");
	expect(observation).toEqual({
		kind: "observed",
		state: "completed",
		failureReason: null,
		billing: { status: "reported", credits: "2" },
		resultUrl: url,
		expiresAt: null,
		retryAfter: null,
	});
	const refused = createPoyoImage(async () =>
		Response.json(
			{ code: 403, error: { type: "permission_denied_error", message: "fixture" } },
			{ status: 403 },
		),
	);
	expect(
		await refused.submit("fixture", {
			url: "https://api.poyo.ai/api/generate/submit",
			method: "POST",
			body: { model: "z-image", input: { prompt: "x", size: "1:1" } },
		} as never),
	).toEqual({ kind: "rejected", reason: "permission" });
});

// A rate-limited status read (G13e). Poyo.ai's limiter replies `code: 429` with
// `rate_limit_error`; the same body on HTTP 200 counts too. Every other temporary failure does not.
test("a Poyo.ai status 429, or code 429 on HTTP 200, is limited; other temporary failures are not", async () => {
	const limiter = {
		code: 429,
		error: { type: "rate_limit_error", message: "Rate limit exceeded" },
	};
	const read = (reply: () => Response | Promise<Response>) =>
		createPoyoImage(async () => reply()).status(key, taskId);
	for (const reply of [
		() => new Response(null, { status: 429, headers: { "Retry-After": "7" } }),
		() => Response.json(limiter, { status: 429 }),
		() => Response.json(limiter),
	])
		expect(await read(reply)).toMatchObject({ kind: "temporary", limited: true });
	for (const reply of [
		() => new Response(null, { status: 500 }),
		() => new Response(null, { status: 503, headers: { "Retry-After": "25" } }),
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
