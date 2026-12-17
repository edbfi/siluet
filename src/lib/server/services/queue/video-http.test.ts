import { expect, test } from "bun:test";
import type { RequestEvent } from "@sveltejs/kit";
import { POST } from "../../../../routes/video/queue/+server";
import {
	h3MaxOperation,
	seedanceKeyframeOperations,
	seedanceOperation,
} from "../../../shared/media-catalog/registry";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { videoQueueRows } from "../../providers/poyo/video-queue";
import { videoAction } from "./video-http";

const [row] = videoQueueRows;

function event(path: string, body: unknown, result: object) {
	const seen: { queue: string; action: string; input: unknown }[] = [];
	const queue = (name: string) => {
		const answer = (action: string) => async (_owner: string, input: unknown) => {
			seen.push({ queue: name, action, input });
			return result;
		};
		return { review: answer("review"), submit: answer("submit") };
	};
	const value = {
		request: new Request(`http://studio.test${path}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: typeof body === "string" ? body : JSON.stringify(body),
		}),
		locals: {
			owner: "owner",
			studio: { videoQueue: queue("shipped"), derivedVideoQueue: queue("derived") },
		},
	} as unknown as RequestEvent;
	return { event: value, seen };
}
function post(body: unknown, result: object = { token: "t" }) {
	const { event: value, seen } = event("/video/review", body, result);
	return { response: videoAction(value, "review"), seen };
}
/** The Queue route itself, as the page posts to it. */
function queue(body: unknown, result: object) {
	const { event: value, seen } = event("/video/queue", body, result);
	return {
		response: POST(value as Parameters<typeof POST>[0]) as Promise<Response>,
		seen,
	};
}

test("a derived text-to-video key goes to the derived queue, and H3 Max keeps its own", async () => {
	const derived = post({
		draft: { ...createDerivedVideoDraft(row), prompt: "A kite over dunes" },
		operationKey: row.key,
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	expect((await derived.response).status).toBe(200);
	expect(derived.seen.map(({ queue }) => queue)).toEqual(["derived"]);
	const shipped = post({
		draft: { prompt: "A kite over dunes", duration: 5, resolution: "768p", aspect_ratio: "16:9" },
		operationKey: h3MaxOperation.key,
		count: 1,
		retryLimit: 0,
		acceptTerms: false,
	});
	expect((await shipped.response).status).toBe(200);
	expect(shipped.seen.map(({ queue }) => queue)).toEqual(["shipped"]);
	expect((await post({ operationKey: row.key }).response).status).toBe(400);
});

test("the Queue route answers 503 while shutting down, so the page says nothing was sent", async () => {
	const draft = { ...createDerivedVideoDraft(row), prompt: "A kite over dunes" };
	const request = {
		draft,
		operationKey: row.key,
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
		token: "t",
	};
	const derived = queue(request, { error: "closing" });
	const answer = await derived.response;
	expect(answer.status).toBe(503);
	expect(await answer.json()).toEqual({ error: "closing" });
	expect(derived.seen.map(({ queue, action }) => `${queue}.${action}`)).toEqual(["derived.submit"]);
	const shipped = queue(
		{
			draft: { prompt: "A kite over dunes", duration: 5, resolution: "768p", aspect_ratio: "16:9" },
			operationKey: h3MaxOperation.key,
			count: 1,
			retryLimit: 0,
			acceptTerms: false,
			token: "t",
		},
		{ error: "closing" },
	);
	expect((await shipped.response).status).toBe(503);
	expect(shipped.seen.map(({ queue, action }) => `${queue}.${action}`)).toEqual(["shipped.submit"]);
});

for (const { key, roles } of [seedanceOperation, ...seedanceKeyframeOperations]) {
	test(`Seedance ${key.operation} refuses rounded integers on Review and Queue`, async () => {
		const payload = JSON.stringify({
			operationKey: key,
			draft: {
				prompt: "A kite",
				...(roles.length
					? { frames: roles.map((role, i) => ({ role, url: `https://example.org/${i}.png` })) }
					: { aspect_ratio: "16:9" }),
				resolution: "720p",
				generate_audio: true,
				duration: 30,
				seed: 0,
			},
			count: 1,
			retryLimit: 0,
			acceptTerms: false,
		});
		for (const submit of [post, queue]) {
			for (const [literal, status] of [
				['"duration":30.00000000000000001', 400],
				['"duration":30,"seed":4294967295.00000000001', 400],
				['"duration":3e1,"seed":-0', 200],
			] as const) {
				const { response, seen } = submit(payload.replace('"duration":30,"seed":0', literal), {
					ok: true,
				});
				expect((await response).status).toBe(status);
				expect(seen).toHaveLength(status === 200 ? 1 : 0);
			}
		}
	});
}
