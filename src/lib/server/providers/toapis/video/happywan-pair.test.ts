import { expect, mock, spyOn, test } from "bun:test";
import * as imageJob from "../../image-job";
import { matchesBillingOnly, observedResultLinks } from "../../result-links";
import { createToapisVideo, readOfflineHappyWanPair, submitOfflineHappyWanPair } from "../video";
import { decodeHappyWanPair, observedHappyWanPair } from "./happywan-pair";

const identity = { provider: "toapis", model: "happywan", taskId: "task_pair" } as const;
const host = "https://cdn.example.net";
const file = {
	url: `${host}/clip?token=1#video`,
	fallback_url: `${host}/secondary`,
	last_frame_url: `${host}/clip?token=2#frame`,
	fallback_last_frame_url: `${host}/other`,
};
const envelope = {
	id: identity.taskId,
	object: "generation.task",
	model: identity.model,
	status: "completed",
	client_business_id: "assigned",
	billing: { status: "settled", credits: "5" },
	expires_at: 1800000000,
	result: { type: "video", data: [file] },
};
async function decode(body: unknown, distinct: (url: string) => boolean = () => true) {
	const reply = await imageJob.requestImageJson(
		async () => (typeof body === "string" ? new Response(body) : Response.json(body)),
		"https://api.toapis.com",
		"fixture",
	);
	return decodeHappyWanPair(reply, identity.taskId, distinct);
}
function withFile(change: Record<string, unknown>) {
	return { ...envelope, result: { type: "video", data: [{ ...file, ...change }] } };
}
test("a requested frame has its own primary and alternate, invisible to ordinary video Save", async () => {
	const single = await createToapisVideo(async () => Response.json(envelope)).status(
		{ origin: "https://api.toapis.com", key: "fixture" },
		null,
		identity.taskId,
		identity.model,
		{ strictMp4: "happywan-original", distinctOutput: () => true },
	);
	expect(observedResultLinks(single, identity)?.map((link) => link.position)).toEqual([1, 1]);
	expect(observedHappyWanPair(single, identity.taskId)).toBeNull();
	const pair = await decode(envelope);
	expect(pair).toMatchObject({
		kind: "observed",
		state: "completed",
		billing: { status: "settled", credits: "5" },
		expiresAt: 1800000000000,
		resultUrl: null,
	});
	expect(observedResultLinks(pair, identity)).toEqual([
		{ position: 1, role: "primary", state: "available", url: file.url },
		{ position: 1, role: "alternate", state: "available", url: file.fallback_url },
		{ position: 2, role: "primary", state: "available", url: file.last_frame_url },
		{ position: 2, role: "alternate", state: "available", url: file.fallback_last_frame_url },
	]);
	expect(observedHappyWanPair(pair, identity.taskId)).toEqual([
		{ state: "available", url: file.url },
		{ state: "available", url: file.last_frame_url },
	]);
	expect(observedHappyWanPair(pair, "other")).toBeNull();
	expect(observedHappyWanPair({ ...pair }, identity.taskId)).toBeNull();
	expect(JSON.stringify(pair)).not.toContain(host);
});
test("missing and invalid primaries stay distinct, backups remain Jobs-only", async () => {
	for (const [field, index] of [
		["url", 0],
		["last_frame_url", 1],
	] as const) {
		for (const [value, state] of [
			[undefined, "missing"],
			[null, "invalid"],
			["https://127.0.0.1/x", "invalid"],
		] as const) {
			const answer = await decode(
				withFile({ [field]: value, message: { last_frame_url: `${host}/decoy` } }),
			);
			const candidates = observedHappyWanPair(answer, identity.taskId);
			expect(candidates?.[index]).toEqual({ state });
			expect(
				observedResultLinks(answer, identity)?.find(
					(link) => link.position === index + 1 && link.role === "primary",
				)?.state,
			).toBe(state);
			expect(candidates?.[1 - index].state).toBe("available");
			expect(
				observedResultLinks(answer, identity)?.filter(
					(l) => l.role === "alternate" && l.state === "available",
				),
			).toHaveLength(2);
		}
	}
});
test("a declared container conflict holds video Save alone", async () => {
	for (const [url, state] of [
		[undefined, "missing"],
		[null, "invalid"],
	] as const) {
		const answer = await decode(withFile({ url, format: "mov" }));
		expect(observedHappyWanPair(answer, identity.taskId)?.[0]).toEqual({ state });
	}
	for (const body of [
		withFile({ format: "mov" }),
		{ ...envelope, generation: { output_format: "webm" } },
	]) {
		const answer = await decode(body);
		expect(observedHappyWanPair(answer, identity.taskId)).toEqual([
			{ state: "held" },
			{ state: "available", url: file.last_frame_url },
		]);
		expect(
			observedResultLinks(answer, identity)?.filter((l) => l.state === "available"),
		).toHaveLength(4);
	}
});
test("address comparisons retain queries, ignore fragments and never let a backup suppress a primary", async () => {
	const alias = "https://CDN.example.net:443/sub/../clip?token=1#different";
	for (const [edit, kept] of [
		[{ last_frame_url: alias }, [file.fallback_url, file.fallback_last_frame_url]],
		[{ fallback_last_frame_url: alias }, [file.url, file.fallback_url, file.last_frame_url]],
		[{ fallback_url: alias }, [file.url, file.last_frame_url, file.fallback_last_frame_url]],
		[{ fallback_last_frame_url: `${file.fallback_url}#again` }, [file.url, file.last_frame_url]],
		[{ last_frame_url: alias, fallback_url: file.url }, [file.fallback_last_frame_url]],
	] as const) {
		const answer = await decode(withFile(edit));
		expect(
			observedResultLinks(answer, identity)?.flatMap((l) =>
				l.state === "available" ? [l.url] : [],
			),
		).toEqual([...kept]);
		expect(
			observedHappyWanPair(answer, identity.taskId)?.flatMap((l) =>
				l.state === "available" ? [l.url] : [],
			),
		).toEqual("last_frame_url" in edit ? [] : [file.url, file.last_frame_url]);
	}
});
test("an excluded address is never returned to either consumer", async () => {
	const answer = await decode(
		envelope,
		(url) => url !== file.last_frame_url && url !== file.fallback_url,
	);
	expect(
		observedResultLinks(answer, identity)?.flatMap((l) => (l.state === "available" ? [l.url] : [])),
	).toEqual([file.url, file.fallback_last_frame_url]);
	expect(observedHappyWanPair(answer, identity.taskId)?.[1]).toEqual({ state: "invalid" });
});
test("matching task can settle billing despite a rejected result", async () => {
	for (const body of [
		{ ...envelope, expires_at: "tomorrow" },
		{ ...envelope, result: [{ task_id: envelope.id }] },
		{ ...envelope, result: { ...envelope.result, type: "image" } },
		...[
			{ role: "input" },
			{ file_type: "image" },
			{ status: "failed" },
			{ error: {} },
			{ success: false },
		].flatMap((edit) => [withFile(edit), { ...envelope, result: { ...envelope.result, ...edit } }]),
		...[file, [], [file, file], [null], [file, null]].map((data) => ({
			...envelope,
			result: { type: "video", data },
		})),
	]) {
		const answer = await decode(body);
		expect(answer).toMatchObject({
			kind: "observed",
			billing: { credits: "5" },
			unsupportedVideoResult: true,
		});
		expect(matchesBillingOnly(answer, identity)).toBe(true);
		expect(observedResultLinks(answer, identity)).toEqual([]);
		expect(observedHappyWanPair(answer, identity.taskId)).toBeNull();
	}
});
test("ambiguity or identity conflict anywhere, including discarded files, stops settlement", async () => {
	for (const body of [
		{ ...envelope, id: "different" },
		{ ...envelope, billing: { ...envelope.billing, task_id: "other" } },
		{ ...envelope, generation: { model_id: "happywan-prime" } },
		{ ...envelope, generation: { usage: { task_id: "other" } } },
		{ ...envelope, usage: { tool_usage: { model_id: "happywan-prime" } } },
		{ ...envelope, object: "video" },
		{ ...envelope, model: "happywan-prime" },
		{ ...envelope, result: { ...envelope.result, task_id: "other" } },
		{ ...envelope, result: [{ task_id: "other" }] },
		{ ...envelope, result: [{ data: [{ model_id: "other" }] }] },
		{ ...envelope, result: { type: "video", data: [file, { model_id: "other" }] } },
		{ ...envelope, result: { type: "video", data: { ...file, task_id: "other" } } },
		JSON.stringify(envelope).replace(
			'"last_frame_url"',
			String.raw`"last_frame_u\u0072l":null,"last_frame_url"`,
		),
		JSON.stringify(envelope).replace('"credits"', '"credits":"2","credits"'),
	]) {
		const answer = await decode(body);
		expect(answer).toMatchObject({ kind: "paused", reason: "unknown-status" });
		expect(matchesBillingOnly(answer, identity)).toBe(false);
		expect(observedResultLinks(answer, identity)).toBeNull();
		expect(observedHappyWanPair(answer, identity.taskId)).toBeNull();
	}
});

test("failed and unfinished tasks retain one billing status without trusting early media", async () => {
	for (const [status, state, billing] of [
		["in_progress", "running", { status: "pending" }],
		["queued", "waiting", { status: "unknown" }],
		["failed", "failed", { status: "refunded", credits: "0", usd: "0.00" }],
	] as const) {
		const answer = await decode({
			...envelope,
			status,
			billing: { ...billing, cost_usd: "usd" in billing ? billing.usd : undefined },
		});
		expect(answer).toMatchObject({ kind: "observed", state, billing });
		expect(matchesBillingOnly(answer, identity)).toBe(state === "failed");
		expect(observedHappyWanPair(answer, identity.taskId)).toBeNull();
		expect(observedResultLinks(answer, identity)).toBeNull();
	}
});

test("a throttled pair read keeps the query deadline without attaching a task", async () => {
	const response = await imageJob.requestImageJson(
		async () =>
			Response.json(envelope, {
				status: 429,
				headers: {
					"X-RateLimit-Category": "async_query",
					"X-RateLimit-Remaining": "0",
					"X-RateLimit-Reset": "1800000001",
					"Retry-After": "9",
				},
			}),
		"https://api.toapis.com",
		"fixture",
	);
	expect(decodeHappyWanPair(response, identity.taskId, () => true)).toEqual({
		kind: "temporary",
		limited: true,
		queryAfter: 1800000001000,
		retryAfter: "9",
	});
});

test("the offline pair responders only see matching fixture requests", async () => {
	const body = {
		model: "happywan",
		return_last_frame: true,
		reference_task_type: "auto",
		output_format: "mp4",
		disable_nsfw: false,
	};
	const respond = mock((_value: unknown) => Response.json(envelope));
	using wire = spyOn(imageJob, "requestImageJson");
	await submitOfflineHappyWanPair(body, respond);
	await readOfflineHappyWanPair(identity.taskId, respond);
	const route = "https://api.toapis.com/v1/videos/generations";
	expect(wire.mock.calls.map(([, url]) => url)).toEqual([route, `${route}/task_pair`]);
	for (const [read, url] of wire.mock.calls) {
		const submit = url === route;
		const headers = { Authorization: "Bearer fixture", Accept: "application/json" };
		const json = { ...headers, "Content-Type": "application/json" };
		const init = {
			signal: new AbortController().signal,
			...(submit
				? { method: "POST", headers: json, body: JSON.stringify(body) }
				: { method: "GET", headers }),
		};
		await expect(read(`${url}/other`, init)).rejects.toThrow();
		for (const edit of [
			{ method: submit ? "GET" : "POST" },
			{ body: submit ? null : "{}" },
			{ headers: { ...init.headers, Authorization: "Bearer other" } },
			{ headers: { ...init.headers, Accept: "text/plain" } },
			{ headers: submit ? headers : json },
		])
			await expect(read(url, { ...init, ...edit })).rejects.toThrow();
	}
	expect(respond.mock.calls).toEqual([[body], [identity.taskId]]);
});
