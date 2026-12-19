import { expect, test } from "bun:test";
import type { CheckFetch } from "../../providers/connection-check";
import { createPoyoVideo } from "../../providers/poyo/video";
import { matchesBillingOnly, observedResultLinks } from "../../providers/result-links";
import { createToapisVideo } from "../../providers/toapis/video";
import { happyWanExtension } from "./happywan-extension";

// SPEC-video-extension.md, HappyWan one-way extension. These are direct adapter calls only.
const key = "fixture";
const id = "extension_1";
const url = "https://results.example.org/clip.mp4";
const brokenUrl = "https://results.example.org/clip.\nmp4";
const draft = {
	frames: [{ role: "reference_video", url: "https://media.example.org/input.mov?sig=x#one" }],
	prompt: "A boat comes into view.",
	direction: "after",
	duration: 2,
	resolution: "1080p",
	audio: false,
};
const source = draft.frames[0].url.split("#")[0];
const distinctOutput = (value: unknown) =>
	typeof value === "string" && value.split("#")[0] !== source;
const operation = "video-extension";
const accepted = { kind: "accepted", taskId: id } as const;
const rejected = { kind: "rejected", reason: "media-input" } as const;
const paused = { kind: "paused", reason: "unknown-status" };
const held = { state: "completed", unsupportedVideoResult: true, resultUrl: null };
const poyo = "https://api.poyo.ai/api/generate";
const origin = "https://api.toapis.com";
const toapis = `${origin}/v1/videos/generations`;

// Check outside fetch because the adapters turn transport errors into uncertain outcomes.
async function once<T>(
	request: string,
	reply: unknown,
	send: (read: CheckFetch) => Promise<T>,
	body?: unknown,
	status = 200,
) {
	const calls: [string, RequestInit][] = [];
	const result = await send(async (address, init) => {
		calls.push([address, init]);
		if (reply === undefined) throw Error("Lost reply");
		if (typeof reply === "string") return new Response(reply, { status });
		return Response.json(reply, { status });
	});
	expect(calls).toHaveLength(1);
	const [[address, init]] = calls;
	expect(`${init.method} ${address}`).toBe(request);
	expect(init.body).toBe(JSON.stringify(body));
	expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${key}`);
	return result;
}

for (const model of ["happywan", "happywan-prime"] as const) {
	const other = model === "happywan" ? "happywan-prime" : "happywan";
	const task = { task_id: id };
	const file = { file_type: "video", file_url: url };
	const finished = { ...task, model, status: "finished", files: [file], credits_amount: 17 };
	const submitPoyo = (reply?: unknown, status = 200) => {
		const request = happyWanExtension(
			{ provider: "poyo", model, route: "POST /api/generate/submit", operation },
			draft,
		);
		if (!request || !("input" in request.body)) throw Error("Missing Poyo extension");
		const { body } = request;
		const send = (read: CheckFetch) => createPoyoVideo(read).submit(key, body);
		return once(`POST ${poyo}/submit`, reply, send, body, status);
	};
	const readPoyo = (reply: unknown) =>
		once(`GET ${poyo}/status/${id}`, reply, (read) =>
			createPoyoVideo(read).status(key, id, { kind: "happywan-extension", model, distinctOutput }),
		);

	test(`Poyo ${model} extension accepts both acknowledgements and reads by ID`, async () => {
		for (const data of [
			task,
			{ ...task, status: "not_started", created_time: "2026-12-15T10:00:00" },
		])
			expect(await submitPoyo({ code: 200, data })).toEqual(accepted);
		expect(await readPoyo({ code: 200, data: finished })).toMatchObject({
			state: "completed",
			resultUrl: url,
			billing: { status: "reported", credits: "17" },
		});
		expect(await readPoyo({ code: 200, data: { ...finished, task_id: "other" } })).toMatchObject(
			paused,
		);
	});

	test(`Poyo ${model} extension distinguishes a rejected source from uncertain submission`, async () => {
		const error = { type: "file_format_error" };
		expect(await submitPoyo({ code: 400, error }, 400)).toEqual(rejected);
		expect(await submitPoyo({ code: 200, data: task }, 500)).toEqual({ kind: "unknown" });
		for (const reply of [
			undefined,
			{ code: 400, data: task },
			{ code: 200, data: { task_id: "invalid id" } },
			{ code: 200, data: task, error },
			{ code: 200, data: { ...task, error } },
		])
			expect(await submitPoyo(reply)).toEqual({ kind: "unknown" });
	});

	test(`Poyo ${model} extension withholds extra files and conflicting MP4 metadata`, async () => {
		for (const files of [[], [{ file_type: "video" }], [{ ...file, file_url: brokenUrl }]]) {
			const missing = await readPoyo({ code: 200, data: { ...finished, files } });
			expect(missing).toMatchObject({ state: "completed", resultUrl: null });
			expect(missing).not.toHaveProperty("unsupportedVideoResult");
		}
		for (const files of [
			[file, file],
			[file, null],
			[{ file_url: url }],
			[{ ...file, format: "mov" }],
			[{ ...file, label: "last_frame" }],
			[{ ...file, role: "reference_video" }],
			[{ ...file, status: "failed" }],
			[{ ...file, success: false }],
		])
			expect(await readPoyo({ code: 200, data: { ...finished, files } })).toMatchObject({
				...held,
				billing: { status: "reported", credits: "17" },
			});
	});

	const ack = { object: "generation.task", model, id, status: "queued" };
	const item = { url, fallback_url: "https://results.example.org/alternate.mp4" };
	const result = { type: "video", data: [item] };
	const billing = { status: "settled", credits: "21", cost_usd: "0.12" };
	const complete = { ...ack, ...task, status: "completed", result, billing };
	const submitToapis = (reply?: unknown, status = 200) => {
		const request = happyWanExtension(
			{ provider: "toapis", model, route: "POST /v1/videos/generations", operation },
			{ ...draft, watermark: false },
		);
		if (!request || !("video_with_roles" in request.body)) throw Error("Missing ToAPIs extension");
		const { body } = request;
		const send = (read: CheckFetch) =>
			createToapisVideo(read).submit(key, body, null, ["generation.task", "video"]);
		return once(`POST ${toapis}`, reply, send, body, status);
	};
	const readToapis = (reply: unknown) =>
		once(`GET ${toapis}/${id}`, reply, (read) =>
			createToapisVideo(read).status({ key, origin }, null, id, model, {
				strictMp4: "happywan-extension",
				distinctOutput,
			}),
		);

	test(`${model} extension keeps the charge without returning the source clip`, async () => {
		const poyoRead = await readPoyo({
			code: 200,
			data: { ...finished, files: [{ ...file, file_url: source }] },
		});
		const toapisRead = await readToapis({
			...complete,
			result: { ...result, data: [{ ...item, url: source }] },
		});
		for (const [provider, read, credits] of [
			["poyo", poyoRead, "17"],
			["toapis", toapisRead, "21"],
		] as const) {
			const identity = { provider, taskId: id, model };
			expect(read).toMatchObject({ ...held, billing: { credits } });
			expect(matchesBillingOnly(read, identity)).toBe(true);
			expect(observedResultLinks(read, identity) ?? []).toBeEmpty();
		}
		const clean = await readToapis({
			...complete,
			result: { ...result, data: [{ url, fallback_url: source }] },
		});
		expect(clean).toMatchObject({ resultUrl: url, fallback: null });
		expect(observedResultLinks(clean, { provider: "toapis", taskId: id, model })).toEqual([
			{ position: 1, role: "primary", state: "available", url },
		]);
	});

	test(`ToAPIs ${model} extension accepts the exact task or reports an invalid source`, async () => {
		for (const reply of [ack, { ...ack, ...task }])
			expect(await submitToapis(reply)).toEqual(accepted);
		for (const reply of [
			undefined,
			{ ...ack, object: "video" },
			{ ...ack, id: "invalid id" },
			{ ...ack, task_id: "other" },
			{ ...ack, model: other },
		])
			expect(await submitToapis(reply)).toEqual({ kind: "unknown" });
		const error = { code: "invalid_private_assets", type: "invalid_request_error" };
		expect(await submitToapis({ error }, 400)).toEqual(rejected);
		expect(await submitToapis({ error }, 403)).toEqual({ kind: "unknown" });
		expect(await submitToapis({ ...ack, error }, 400)).toEqual({ kind: "unknown" });
	});

	test(`ToAPIs ${model} extension ignores fallback and leaves missing billing unknown`, async () => {
		for (const conflict of [
			{ task_id: "other" },
			{ id: "other", task_id: "other" },
			{ model: other },
		])
			expect(await readToapis({ ...complete, ...conflict })).toMatchObject(paused);
		for (const format of [undefined, null, "MP4"])
			expect(
				await readToapis({
					...complete,
					result: { type: "video", data: [{ ...item, format }] },
					usage: { input_seconds: 9, output_seconds: 2 },
					billing: undefined,
				}),
			).toMatchObject({
				state: "completed",
				taskId: id,
				resultUrl: url,
				fallback: null,
				billing: { status: "unknown" },
			});
	});

	test(`ToAPIs ${model} extension retains settlement while withholding unsupported results`, async () => {
		for (const result of [
			{ type: "image", data: [item] },
			{ type: "video", data: [] },
			{ type: "video", data: [item, item] },
			{ type: "video", data: [item, null] },
			{ type: "video", data: [{ ...item, format: "mov" }] },
			{ type: "video", data: [{ ...item, url: brokenUrl }] },
			{ type: "video", data: [{ ...item, role: "reference_video" }] },
			{ type: "video", data: [{ ...item, status: "failed" }] },
			{ type: "video", data: [{ ...item, error: "failed" }] },
			{ type: "video", success: false, data: [item] },
			{ type: "video", data: [{ fallback_url: item.fallback_url }] },
		])
			expect(await readToapis({ ...complete, result })).toMatchObject({
				...held,
				fallback: null,
				billing: { status: "settled", credits: "21", usd: "0.12" },
			});
	});
	test(`Poyo ${model} holds contradictory errors on completion but tracks a genuine failure`, async () => {
		const error = { type: "file_format_error" };
		for (const data of [
			{ ...finished, error },
			{ ...finished, error_message: "bad source" },
		])
			expect(await readPoyo({ code: 200, data })).toMatchObject(paused);
		expect(
			await readPoyo({ code: 200, data: { ...task, model, status: "failed", error } }),
		).toMatchObject({ kind: "observed", state: "failed", resultUrl: null });
	});
	test(`ToAPIs ${model} extension acknowledgement requires a documented status`, async () => {
		for (const status of ["bogus", undefined])
			expect(await submitToapis({ ...ack, status })).toEqual({ kind: "unknown" });
		for (const status of ["in_progress", "completed", "failed"])
			expect(await submitToapis({ ...ack, status })).toEqual(accepted);
	});
	test(`Poyo ${model} extension refuses conflicting and repeated task evidence`, async () => {
		for (const reply of [
			{ code: 200, task_id: "other", data: task },
			{ code: 200, success: false, data: task },
			{ code: 200, data: { ...task, success: false } },
			{ code: 200, data: { ...task, files: [{ ...file, model_id: other }] } },
			'{"code":200,"data":{"task_id":"other","task_id":"extension_1"}}',
		])
			expect(await submitPoyo(reply)).toEqual({ kind: "unknown" });
		for (const reply of [
			{ code: 200, task_id: "other", data: finished },
			{ code: 200, success: false, data: finished },
			{ code: 200, data: { ...finished, success: false } },
			{ code: 200, data: { ...finished, files: [{ ...file, task_id: "other" }] } },
			JSON.stringify({ code: 200, data: finished }).replace('{"code":', '{"code":400,"code":'),
		])
			expect(await readPoyo(reply)).toMatchObject(paused);
	});
	test(`ToAPIs ${model} extension refuses conflicting and repeated task evidence`, async () => {
		const conflict = { data: [{ task_id: "other" }] };
		expect(await submitToapis({ ...ack, result: conflict })).toEqual({ kind: "unknown" });
		expect(
			await submitToapis(JSON.stringify(ack).replace('{"object":', '{"id":"other","object":')),
		).toEqual({ kind: "unknown" });
		expect(
			await submitToapis(
				'{"error":{"task_id":"other"},"error":{"code":"invalid_private_assets"}}',
				400,
			),
		).toEqual({ kind: "unknown" });
		for (const reply of [
			{ ...complete, result: { ...result, data: [{ ...item, task_id: "other" }] } },
			{ ...complete, status: "failed", result: conflict },
			JSON.stringify(complete).replace('{"object":', '{"id":"other","object":'),
		])
			expect(await readToapis(reply)).toMatchObject(paused);
	});
	test(`ToAPIs ${model} extension keeps usage seconds separate from account charges`, async () => {
		const usage = { input_seconds: 9, output_seconds: 2 };
		expect(await readToapis({ ...complete, usage })).toMatchObject({
			usage: { inputSeconds: 9, outputSeconds: 2 },
			billing: { status: "settled", credits: "21", usd: "0.12" },
		});
		expect(
			await readToapis({ ...complete, usage: { output_seconds: 5 }, billing: undefined }),
		).toMatchObject({ usage: { outputSeconds: 5 }, billing: { status: "unknown" } });
		expect(
			await readToapis({ ...complete, usage: { input_seconds: -1, output_seconds: 2.5 } }),
		).not.toHaveProperty("usage");
	});
	test(`ToAPIs ${model} extension never looks up an unacknowledged task by business ID`, async () => {
		let reads = 0;
		const provider = createToapisVideo(async () => {
			reads++;
			throw Error("Unexpected read");
		});
		expect(
			await provider.status({ key, origin }, "order", null, model, {
				strictMp4: "happywan-extension",
			}),
		).toMatchObject(paused);
		expect(reads).toBe(0);
	});
}
