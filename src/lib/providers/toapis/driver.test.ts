import { expect, test } from "bun:test";
import type { Submission } from "../../core/driver";
import type { Json, JsonObject } from "../../core/json";
import { answer, connect, type Reply } from "../replies.fixture";
import { toapis } from "./driver";
import replies from "./fixtures/replies.json";

const { task } = replies;
const reference = replies.finished.body.client_business_id;

async function send(submission: Partial<Submission>) {
	const { context, sent } = connect(() => answer(replies.accepted.queued));
	const result = await toapis.submit(context, {
		operation: "image.generate",
		model: "example",
		input: {},
		...submission,
	});
	const [request] = sent;
	return {
		result,
		path: request?.url.replace("https://api.toapis.com", ""),
		body: request && JSON.parse(String(request.init.body)),
	};
}

function status(
	reply: Reply,
	operation = "video.generate",
	id: Json = (reply.body as JsonObject).id,
) {
	return toapis.status(connect(() => answer(reply)).context, operation, String(id));
}

test.each([
	["image.generate", "/v1/images/generations"],
	["video.generate", "/v1/videos/generations"],
	["video.create", "/v1/videos"],
	["video.extend-url", "/v1/videos/extend"],
	["midjourney.imagine", "/v1/midjourney/generations/imagine"],
	["midjourney.remix-subtle", "/v1/midjourney/generations/remix-subtle"],
])("sends %s to its documented address", async (operation, path) => {
	const input = { prompt: "A boat", metadata: { seed: 1 } };
	expect(await send({ operation, input })).toMatchObject({
		path,
		body: { model: "example", ...input },
	});
});

test.each(["extend", "remix"])("puts the source video of %s in the address", async (action) => {
	const operation = `video.${action}`;
	const { path, body } = await send({ operation, input: { video_id: "video_1", prompt: "Go on" } });
	expect(path).toBe(`/v1/videos/video_1/${action}`);
	expect(body).toEqual({ model: "example", prompt: "Go on" });
	const inputs: JsonObject[] = [
		{},
		{ video_id: 5 },
		{ video_id: "../images" },
		{ video_id: "a/b" },
	];
	for (const input of inputs)
		expect(await send({ operation, input })).toMatchObject({
			result: { outcome: "refused" },
			path: undefined,
		});
});

test("refuses an action that does not fit the address", async () => {
	for (const action of ["", "Imagine", "a/b", "..", "a?b", "{action}", "a".repeat(41)])
		expect(await send({ operation: `midjourney.${action}` })).toMatchObject({
			result: { outcome: "refused" },
			path: undefined,
		});
});

test("sends its own reference only in the documented field", async () => {
	const input = { client_business_id: "from the input" };
	const value = "job-1";
	expect((await send({ input })).body).toEqual({ model: "example" });
	expect((await send({ input, reference: { field: "client_business_id", value } })).body).toEqual({
		model: "example",
		client_business_id: value,
	});
	expect((await send({ input, reference: { field: "callback_url", value } })).body).toEqual({
		model: "example",
	});
});

test("does not trust a task ID in a reply that reports a failure", async () => {
	const body = { ...replies.accepted.queued.body, success: false };
	const { context } = connect(() => answer({ ...replies.accepted.queued, body }));
	expect(
		await toapis.submit(context, { operation: "video.generate", model: "example", input: {} }),
	).toMatchObject({ outcome: "unknown" });
});

test("asks to repeat a submission the limiter could not count", async () => {
	const { context } = connect(() => answer(replies.refused["limiter down"]));
	expect(
		await toapis.submit(context, { operation: "video.generate", model: "example", input: {} }),
	).toMatchObject({ outcome: "refused", retryAfterMs: 10_000 });
});

test("finds a task only by its exact reference", async () => {
	const find = (reply: Reply, wanted = reference) => {
		const { context, sent } = connect(() => answer(reply));
		return { found: toapis.find?.(context, "image.generate", wanted), sent };
	};
	const { found, sent } = find(replies.finished);
	expect(await found).toBe(task);
	expect(sent[0].url).toBe(`https://api.toapis.com/v1/images/generations/${reference}`);

	expect(await find(replies.missing).found).toBeNull();
	expect(await find(replies.missingNested).found).toBeNull();
	expect(await find(replies.finished, reference.slice(0, -1)).found).toBeNull();
	const { client_business_id, ...unnamed } = replies.finished.body;
	expect(await find({ ...replies.finished, body: unnamed }).found).toBeNull();

	await expect(find(replies.throttled).found).rejects.toMatchObject({ reason: "throttled" });
	await expect(find(replies.finished, "../models").found).rejects.toMatchObject({
		reason: "refused",
	});
});

test("looks each kind of task up at its own address", async () => {
	const { context, sent } = connect(() => answer(replies.missing));
	for (const operation of ["image.generate", "video.create", "midjourney.zoom"])
		await toapis.status(context, operation, "task_1");
	expect(sent.map(({ url }) => url)).toEqual([
		"https://api.toapis.com/v1/images/generations/task_1",
		"https://api.toapis.com/v1/videos/generations/task_1",
		"https://api.toapis.com/v1/midjourney/task_1",
	]);
});

test("asks for a mask, then treats the same state as running", async () => {
	expect(await status(replies.needsMask, "midjourney.inpaint")).toMatchObject({
		state: "needs-input",
		label: "Needs a mask",
		operation: "midjourney.modal",
		input: { task_id: "tsk_img_xxx" },
	});
	expect(await status(replies.needsMask, "midjourney.modal")).toMatchObject({ state: "running" });
});

test("keeps the last frame and both addresses of each file", async () => {
	const files = "https://files.toapis.com/videos/task_example";
	const expiresAt = new Date(1794992060_000);
	expect(await status(replies.lastFrame)).toEqual({
		state: "finished",
		progress: 100,
		charge: { state: "settled", amount: 0.4365, currency: "USD" },
		files: [
			{ url: "https://cdn.example/result.mp4", fallbackUrl: `${files}/result.mp4`, expiresAt },
			{
				url: "https://cdn.example/last-frame.jpg",
				fallbackUrl: `${files}/last-frame.jpg`,
				expiresAt,
			},
		],
	});
});

test("uses the second address of a file when it is the only one", async () => {
	const { result, ...body } = replies.lastFrame.body;
	const data = result.data.map(({ url: _, last_frame_url: __, ...second }) => second);
	const files = "https://files.toapis.com/videos/task_example";
	expect(
		await status({ ...replies.lastFrame, body: { ...body, result: { ...result, data } } }),
	).toMatchObject({ files: [{ url: `${files}/result.mp4` }, { url: `${files}/last-frame.jpg` }] });
});

test("lists every image of a grid, and none for a text result", async () => {
	expect(await status(replies.grid, "midjourney.imagine")).toMatchObject({
		files: [{ url: "https://cdn.example.com/1.png" }, { url: "https://cdn.example.com/2.png" }],
	});
	expect(await status(replies.text, "midjourney.describe")).toMatchObject({
		state: "finished",
		files: [],
	});
});

test("says how many images failed", async () => {
	const { result, ...body } = replies.grid.body;
	const partial = { ...result, failed_images: [{ image_index: 2, error: {} }] };
	expect(await status({ ...replies.grid, body: { ...body, result: partial } })).toMatchObject({
		message: "Images that failed: 1.",
		files: [{}, {}],
	});
});

test("keeps following a task whose outcome the provider still checks", async () => {
	expect(await status(replies.reconciling)).toMatchObject({ state: "running" });
});

test.each<[string, Json, object | undefined]>([
	["nothing", null, undefined],
	["pending", { status: "pending" }, { state: "pending" }],
	[
		"dollars only",
		{ status: "settled", cost_usd: "0.12" },
		{ state: "settled", amount: 0.12, currency: "USD" },
	],
	[
		"credits only",
		{ status: "settled", credits: "12.5" },
		{ state: "settled", amount: 12.5, currency: "credits" },
	],
	["no amount", { status: "settled" }, undefined],
	["a refund with a cost", { status: "refunded", credits: "5" }, undefined],
	["an unknown status", { status: "disputed", credits: "5" }, undefined],
])("reads a charge: %s", async (_, billing, charge) => {
	const body = { ...replies.finished.body, billing };
	expect((await status({ ...replies.finished, body })).charge).toEqual(charge as never);
});

test.each([
	["image/png", "images"],
	["video/mp4", "videos"],
	["audio/mpeg", "audios"],
])("uploads %s to its own address", async (type, path) => {
	const { context, sent } = connect(() => answer(replies.uploaded));
	const { size, url } = replies.uploaded.body.data;
	const stream = () => new Blob([new Uint8Array(size)]).stream();
	expect(await toapis.upload?.(context, { name: "a", type, size, stream })).toEqual({ url });
	expect(sent[0].url).toBe(`https://api.toapis.com/v1/uploads/${path}`);
});
