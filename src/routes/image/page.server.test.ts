import { expect, test } from "bun:test";
import { decodeProjection } from "#lib/shared/media-catalog/decode-projection.ts";
import {
	poyoImageComposer,
	queueRows,
	toapisImageComposer,
} from "#lib/shared/media-catalog/image-queue.ts";
import { expandQueueRows } from "#lib/shared/media-catalog/queue-fields-projection.ts";
import { load } from "./+page.server";

test("Image Studio loads key refusals and expands its packed composer projections", async () => {
	const asked: string[] = [];
	const locals = {
		studio: {
			providers: { imageAvailability: async () => ({ eligibleProviders: ["poyo"] }) },
			cleaning: { read: async () => "remove" },
			refusals: {
				current: async (provider: string) => {
					asked.push(provider);
					return [{ model: "flux-dev", refusedAt: 1_799_000_000_000 }];
				},
			},
		},
	};
	const data = await load({ locals, url: new URL("http://localhost/image") } as never);
	if (!data) throw new Error("Missing Image Studio page data.");
	expect(asked).toEqual(["poyo"]);
	expect(data.refusals).toEqual([{ model: "flux-dev", refusedAt: 1_799_000_000_000 }]);
	expect(data.eligibleProviders).toEqual(["poyo"]);
	expect(data).not.toHaveProperty("poyoImageComposer");
	expect(data).not.toHaveProperty("toapisImageComposer");
	const decoded = await decodeProjection(data.imageComposer);
	expect(JSON.stringify(decoded.poyoImageComposer)).toBe(JSON.stringify(poyoImageComposer));
	expect(JSON.stringify(decoded.toapisImageComposer)).toBe(JSON.stringify(toapisImageComposer));
	expect(
		JSON.stringify([
			...expandQueueRows(decoded.poyoImageComposer),
			...expandQueueRows(decoded.toapisImageComposer),
		]),
	).toBe(JSON.stringify(queueRows));
});
