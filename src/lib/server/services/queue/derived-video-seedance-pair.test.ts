import { expect, test } from "bun:test";
import sources from "../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { errorGuide } from "../../providers/toapis/error-guide";
import { seedancePricingGuide } from "../../providers/toapis/flash-edit";
import { createToapisVideo, submitOfflineSeedancePair } from "../../providers/toapis/video";
import { extensionFramingGuide } from "../../providers/toapis/video/extension-evidence";
import { seedancePairDigest } from "../../providers/toapis/video/seedance-2-pair";
import inventory from "../../providers/toapis/video-rows-inventory.json";
import { videoStatusGuide } from "../../providers/toapis/video-status-guide";
import { parseDerivedVideoRequest } from "./derived-video/request";
import { derivedVideoRows, resolveQueueVideo } from "./derived-video/rows";
import { resolveSeedanceTextPair } from "./derived-video/seedance-pair";

const id = "019488ba-4300-7123-8abc-ff0909080765";
const prompt = "Wind in the pines";
const models = ["seedance-2-fast", "seedance-2-mini"] as const;
function request(model: string, options: Record<string, unknown>) {
	const key = {
		provider: "toapis",
		model,
		route: "POST /v1/videos/generations",
		operation: "text-to-video",
	};
	const live = parseDerivedVideoRequest({
		operationKey: key,
		draft: { model, operation: key.operation, prompt: `  ${prompt}  `, options },
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	if (!live) throw Error("Invalid Seedance pair fixture");
	return live;
}

const settings = { duration: 4, resolution: "720p", aspect_ratio: "16:9", generate_audio: false };
const pair = { ...settings, return_last_frame: true };

test.each(models)(
	"%s sends a correlated text pair only through the offline fixture",
	async (model) => {
		const posts: string[] = [];
		const respond = (body: string) => {
			posts.push(body);
			return Response.json({
				object: "generation.task",
				model,
				id: "pair_task",
				client_business_id: `siluet-${id}`,
			});
		};
		const ordinary = request(model, settings);
		expect(resolveQueueVideo(ordinary, derivedVideoRows)?.body).toMatchObject({
			return_last_frame: false,
		});
		expect(resolveSeedanceTextPair(ordinary, derivedVideoRows)).toBeNull();

		for (const tools of [false, true]) {
			const live = request(
				model,
				tools ? { tools: "web_search", seed: 0, watermark: false, ...pair } : pair,
			);
			expect(resolveQueueVideo(live, derivedVideoRows)).toBeNull();
			const prepared = resolveSeedanceTextPair(live, derivedVideoRows);
			if (!prepared) throw Error("Missing offline pair");
			expect(await prepared.submit(id, respond)).toEqual({ kind: "accepted", taskId: "pair_task" });
			expect(await prepared.submit(id, respond)).toEqual({
				kind: "rejected",
				reason: "validation",
			});
			expect(posts.at(-1)).toBe(
				JSON.stringify({
					duration: 4,
					resolution: "720p",
					aspect_ratio: "16:9",
					generate_audio: false,
					...(tools && { seed: 0, watermark: false, tools: [{ type: "web_search" }] }),
					disable_nsfw: false,
					return_last_frame: true,
					model,
					prompt,
					client_business_id: `siluet-${id}`,
				}),
			);
		}
		expect(posts).toHaveLength(2);
	},
);

test("the offline submitter refuses an invalid pair before contacting the fixture", async () => {
	const body = { ...pair, model: models[0], prompt, disable_nsfw: false };
	const business = `siluet-${id}`;
	const posts: string[] = [];
	const respond = (value: string) => {
		posts.push(value);
		return new Response();
	};
	const rejected = { kind: "rejected", reason: "validation" } as const;
	for (const change of [
		{ model: "happywan" },
		{ return_last_frame: false },
		{ disable_nsfw: true },
	]) {
		expect(await submitOfflineSeedancePair({ ...body, ...change }, business, respond)).toEqual(
			rejected,
		);
	}
	const preset = { ...body, client_business_id: business };
	// @ts-expect-error The adapter must also refuse a caller-supplied ID at runtime.
	expect(await submitOfflineSeedancePair(preset, business, respond)).toEqual(rejected);
	expect(await submitOfflineSeedancePair(body, "", respond)).toEqual(rejected);
	expect(posts).toBeEmpty();
});

test.each(models)("%s single dispatch refuses the last-frame flag before a POST", async (model) => {
	let sent = false;
	const adapter = createToapisVideo(async () => {
		sent = true;
		return new Response();
	});
	const body = { ...pair, model, prompt, disable_nsfw: false };
	expect(await adapter.submit("fixture", body, `siluet-${id}`)).toEqual({
		kind: "rejected",
		reason: "validation",
	});
	expect(sent).toBeFalse();
});

test.each(models)(
	"%s keeps all twelve fixed cells and rejects held or substituted options",
	(model) => {
		for (const resolution of ["480p", "720p"])
			for (const aspect_ratio of ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"]) {
				const live = request(model, {
					...pair,
					duration: 15,
					generate_audio: true,
					seed: -1,
					watermark: true,
					resolution,
					aspect_ratio,
				});
				expect(resolveSeedanceTextPair(live, derivedVideoRows)).not.toBeNull();
			}
		for (const change of [
			{ return_last_frame: false },
			{ return_last_frame: "true" },
			{ disable_nsfw: true },
			{ client_business_id: "other" },
		]) {
			expect(
				resolveSeedanceTextPair(request(model, { ...pair, ...change }), derivedVideoRows),
			).toBeNull();
		}
		const live = request(model, pair);
		for (const extra of [
			{ frames: [] },
			{ references: ["https://example.org/input"] },
			{ files: [{}] },
		])
			expect(
				resolveSeedanceTextPair({ ...live, draft: { ...live.draft, ...extra } }, derivedVideoRows),
			).toBeNull();
	},
);

test.each(models)("%s refuses automatic pairs at projection and direct handoff", async (model) => {
	const posts: string[] = [];
	for (const change of [
		{ duration: -1 },
		{ aspect_ratio: "adaptive" },
		{ duration: -1, aspect_ratio: "adaptive" },
	]) {
		const options = { ...pair, ...change };
		expect(resolveSeedanceTextPair(request(model, options), derivedVideoRows)).toBeNull();
		const result = await submitOfflineSeedancePair(
			{ ...options, model, prompt, disable_nsfw: false },
			`siluet-${id}`,
			(body) => {
				posts.push(body);
				return new Response();
			},
		);
		expect(result).toEqual({ kind: "rejected", reason: "validation" });
	}
	expect(posts).toBeEmpty();
});

test("Seedance text pairs reject other editions and operations", () => {
	for (const model of ["seedance-2", "seedance-2-5-flash", "seedance-2-mini-global", "happywan"])
		expect(resolveSeedanceTextPair(request(model, pair), derivedVideoRows)).toBeNull();
	const live = request(models[0], pair);
	for (const change of [
		{ provider: "poyo" },
		{ route: "POST /api/generate/submit" },
		{ operation: "first-frame-to-video" },
		{ extra: true },
	])
		expect(
			resolveSeedanceTextPair(
				{ ...live, key: { ...live.key, ...change } } as typeof live,
				derivedVideoRows,
			),
		).toBeNull();
});

test.each(models)(
	"%s rechecks the full row and each external pin through dispatch",
	async (model) => {
		let sent = false;
		const respond = () => {
			sent = true;
			return new Response();
		};
		const live = request(model, pair);
		const original = derivedVideoRows.row(live.key);
		if (!original) throw Error("Missing Seedance text row");
		let row = original;
		const rows = { ...derivedVideoRows, row: () => row };
		const prepare = () => {
			const prepared = resolveSeedanceTextPair(live, rows);
			if (!prepared) throw Error("Missing offline pair");
			return prepared;
		};
		const refuse = async (change: () => void, restore: () => void) => {
			const prepared = prepare();
			try {
				change();
				expect(resolveSeedanceTextPair(live, rows)).toBeNull();
				expect(await prepared.submit(id, respond)).toEqual({
					kind: "rejected",
					reason: "validation",
				});
			} finally {
				restore();
			}
		};
		for (const changed of [
			{ ...original, contract: "stale" },
			{ ...original, fields: original.fields.slice(1) },
			{ ...original, fixed: { ...original.fixed, return_last_frame: true } },
		]) {
			expect(seedancePairDigest(changed)).toBeNull();
			await refuse(
				() => {
					row = changed;
				},
				() => {
					row = original;
				},
			);
		}
		const generation = inventory.text.find((entry) => entry.model === model);
		if (!generation) throw Error("Missing inventory record");
		for (const guide of [
			generation,
			sources.pages.catalog,
			sources.pages.modelList,
			videoStatusGuide,
			errorGuide,
			seedancePricingGuide,
			extensionFramingGuide,
		]) {
			const pin = guide.sha256;
			await refuse(
				() => Object.assign(guide, { sha256: "stale" }),
				() => Object.assign(guide, { sha256: pin }),
			);
		}
		const ordered = prepare();
		// Contract digests sort keys, but the POST must retain the prepared field order.
		row = { ...original, fixed: { return_last_frame: false, disable_nsfw: false } };
		expect(prepare().digest).toBe(ordered.digest);
		expect(await ordered.submit(id, respond)).toEqual({ kind: "rejected", reason: "validation" });
		row = original;
		expect(await prepare().submit(crypto.randomUUID(), respond)).toEqual({
			kind: "rejected",
			reason: "validation",
		});
		const changed = prepare();
		live.draft.options.duration = 5;
		expect(await changed.submit(id, respond)).toEqual({ kind: "rejected", reason: "validation" });
		expect(sent).toBeFalse();
	},
);

test("a conflicting business ID leaves the pair uncertain without another POST", async () => {
	const model = models[0];
	const prepared = resolveSeedanceTextPair(request(model, pair), derivedVideoRows);
	if (!prepared) throw Error("Missing offline pair");
	let calls = 0;
	const respond = () => {
		calls++;
		return Response.json({
			object: "generation.task",
			model,
			id: "pair_task",
			client_business_id: `siluet-${id}`,
			metadata: { client_business_id: "another" },
		});
	};
	expect(await prepared.submit(id, respond)).toEqual({ kind: "unknown" });
	expect(await prepared.submit(id, respond)).toEqual({ kind: "rejected", reason: "validation" });
	expect(calls).toBe(1);
});
