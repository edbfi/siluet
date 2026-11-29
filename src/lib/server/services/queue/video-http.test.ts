import { expect, test } from "bun:test";
import type { RequestEvent } from "@sveltejs/kit";
import { h3MaxOperation } from "../../../shared/media-catalog/registry";
import { videoQueueRows } from "../../../shared/media-catalog/video-queue";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { videoAction } from "./video-http";

const [row] = videoQueueRows;

function post(body: unknown) {
	const seen: { queue: string; input: unknown }[] = [];
	const queue = (name: string) => ({
		review: async (_owner: string, input: unknown) => {
			seen.push({ queue: name, input });
			return { token: "t" };
		},
	});
	const event = {
		request: new Request("http://studio.test/video/review", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		}),
		locals: {
			owner: "owner",
			studio: { videoQueue: queue("shipped"), derivedVideoQueue: queue("derived") },
		},
	} as unknown as RequestEvent;
	return { response: videoAction(event, "review"), seen };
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
