import { expect, test } from "bun:test";
import { toapisImageUrl } from "../../../shared/image-studio/toapis-derived";
import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import { createToapisImage } from "./image";

const model = "gemini-nano-banana-2.1-official";
const credential = { origin: toapisOrigin, key: "sample-key" } as const;
const task = {
	object: "generation.task",
	id: "tsk_parent",
	model,
	status: "completed",
	expires_at: 1_800_000_000,
	result: {
		type: "image",
		data: [{ url: "https://example.net/private.png" }],
		text: "private instructions",
		continuation_available: true,
	},
	billing: { status: "settled", credits: "15", cost_usd: "0.075" },
};
const request = {
	method: "POST",
	url: toapisImageUrl,
	body: { model, prompt: "follow up", n: 1, previous_task_id: "tsk_parent" },
} as const;
const check = (body: unknown) =>
	createToapisImage(async () => Response.json(body)).continuation(credential, task.id);

test("one authenticated GET discards the parent's prompt, text, URL and billing", async () => {
	const calls: unknown[] = [];
	const api = createToapisImage(async (url, init) => {
		calls.push([url, init.method, new Headers(init.headers).get("Authorization")]);
		return Response.json(task);
	});
	expect(await api.continuation(credential, task.id)).toEqual({
		kind: "available",
		expiresAt: 1_800_000_000_000,
		retryAfter: null,
	});
	expect(calls).toEqual([[`${toapisImageUrl}/tsk_parent`, "GET", "Bearer sample-key"]]);
	for (const id of ["", "a?".repeat(5), "a".repeat(257)])
		expect((await api.continuation(credential, id)).kind).toBe("unconfirmed");
	expect(calls).toHaveLength(1);
});

test("expiry is optional, in positive integer seconds and retained on refusal", async () => {
	expect(await check({ ...task, expires_at: undefined })).toMatchObject({
		kind: "available",
		expiresAt: null,
	});
	for (const expires_at of ["1800000000", 0, 1.5, -1, 8.64e12 + 1, null])
		expect((await check({ ...task, expires_at })).kind).toBe("unconfirmed");
	for (const continuation_available of [false, undefined, "true", 1, null]) {
		const result = await check({ ...task, result: { ...task.result, continuation_available } });
		expect(result).toMatchObject({
			kind: continuation_available === false ? "refused" : "unconfirmed",
			expiresAt: 1_800_000_000_000,
		});
	}
});

test("ambiguous, failed or malformed results never authorize a follow-up", async () => {
	for (const patch of [
		{ id: "other" },
		{ object: "task" },
		{ model: "other" },
		{ status: "failed" },
		{ status: "queued" },
		{ success: false },
		{ error: { message: "private instructions" } },
		{ metadata: { task_id: "other" } },
		{ result: null },
	])
		expect((await check({ ...task, ...patch })).kind).toBe("unconfirmed");
	for (const result of [
		{ type: undefined },
		{ type: "video" },
		{ error: { message: "private refusal" } },
		{ success: false },
		{ data: [{ url: "https://example.net", status: "failed" }] },
		{ data: [{ url: "https:invalid" }] },
		{ failed_images: [{ image_index: 0 }] },
		{ failed_images: { image_index: 0 } },
		{ data: [] },
		{ data: [...task.result.data, ...task.result.data] },
		{ data: [{ url: "http://example.net" }] },
		{ data: [{ url: "https://owner@example.net" }] },
		{ data: [{ url: `https://example.net/${"x".repeat(8192)}` }] },
		{ data: [{ url: "https://example.net", model_id: "other" }] },
	])
		expect((await check({ ...task, result: { ...task.result, ...result } })).kind).toBe(
			"unconfirmed",
		);
});

test("strict checks cover every duplicate and contradicting identity before billing or acceptance", async () => {
	for (const raw of [
		JSON.stringify(task).replace('"text":', '"text":"duplicate","text":'),
		JSON.stringify({ ...task, object: undefined }),
		JSON.stringify({ ...task, metadata: { echo: [{ model: "other" }] } }),
		JSON.stringify({ ...task, model: undefined }),
		JSON.stringify({ ...task, status: "failed" }),
		JSON.stringify({ ...task, result: { type: "image", data: [], failed_images: [{}] } }),
		JSON.stringify({ ...task, result: { ...task.result, success: false } }),
	]) {
		const api = createToapisImage(async () => new Response(raw));
		expect((await api.continuation(credential, task.id)).kind).toBe("unconfirmed");
		expect(await api.submit(credential.key, request)).toEqual({ kind: "unknown" });
		expect(await api.status(credential, task.id, undefined, model, "continued")).toEqual({
			kind: "paused",
			reason: "unknown-status",
			retryAfter: null,
		});
	}
	const ordinary = createToapisImage(async () =>
		Response.json({ ...task, object: undefined, model: undefined }),
	);
	expect((await ordinary.status(credential, task.id, undefined, model)).kind).toBe("observed");
	const api = createToapisImage(async () => Response.json({ ...task, id: "tsk_child" }));
	expect(await api.submit(credential.key, request)).toEqual({
		kind: "accepted",
		taskId: "tsk_child",
	});
	expect(await api.status(credential, "tsk_child", undefined, model, "continued")).toMatchObject({
		kind: "observed",
		state: "completed",
		billing: { credits: "15" },
	});
	expect(
		JSON.stringify(await api.status(credential, "tsk_child", undefined, model, "continued")),
	).not.toContain("private instructions");
});

test("a failed follow-up with no delivery keeps its refund and discards error details", async () => {
	const error = { message: "private instructions" };
	const billing = { status: "refunded", credits: "0", cost_usd: "0" };
	for (const result of [undefined, { error }, { data: [], failed_images: [error] }]) {
		const api = createToapisImage(async () =>
			Response.json({ ...task, id: "tsk_child", status: "failed", error, result, billing }),
		);
		const observed = await api.status(credential, "tsk_child", undefined, model, "continued");
		expect(observed).toMatchObject({
			kind: "observed",
			state: "failed",
			billing: { status: "refunded", credits: "0", usd: "0" },
			resultUrl: null,
		});
		expect(JSON.stringify(observed)).not.toContain(error.message);
	}
});

test("an unreadable or discarded reply still carries the full query hold", async () => {
	const api = createToapisImage(
		async () =>
			new Response("private instructions", {
				status: 429,
				headers: {
					"Retry-After": "90000",
					"X-RateLimit-Category": "async_query",
					"X-RateLimit-Remaining": "0",
					"X-RateLimit-Reset": "1800000000",
				},
			}),
	);
	expect(await api.continuation(credential, task.id)).toEqual({
		kind: "unconfirmed",
		expiresAt: null,
		retryAfter: "90000",
		limited: true,
		queryAfter: 1_800_000_000_000,
	});
});

test("a matching task refusal still shortens the deadline without retaining any excerpt", async () => {
	const error = { message: "prior prompt with private instructions" };
	expect(await check({ ...task, success: false, error })).toEqual({
		kind: "unconfirmed",
		retryAfter: null,
		expiresAt: 1_800_000_000_000,
	});
	expect(await check({ ...task, id: "other", success: false, error })).toEqual({
		kind: "unconfirmed",
		retryAfter: null,
		expiresAt: null,
	});
});
