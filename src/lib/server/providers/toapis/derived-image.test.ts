import { expect, test } from "bun:test";
import { createDerivedDraft, type DerivedDraft } from "../../../shared/image-studio/derived";
import { buildToapisDerivedTemplate } from "../../../shared/image-studio/toapis-derived";
import { queueRowFor as toapisQueueRowFor } from "../../../shared/media-catalog/image-queue";
import { imageContract } from "../poyo/image-contracts";
import { queueSchemas } from "../poyo/queue-schemas";
import { toapisImageContract, toapisSchemas } from "./image-contracts";

for (const model of ["minimax-h3-image", "gpt-image-2.5-flare"]) {
	test(`ToAPIs and Poyo resolve independent contracts for ${model}`, () => {
		const key = {
			provider: "toapis",
			route: "POST /v1/images/generations",
			model,
			operation: "text-to-image",
		} as const;
		const poyo = { ...key, provider: "poyo", route: "POST /api/generate/submit" } as const;
		expect(imageContract(key)).toBeUndefined();
		expect(queueSchemas(key)).toBeUndefined();
		expect(toapisImageContract(poyo)).toBeUndefined();
		expect(toapisSchemas(poyo)).toBeUndefined();
		expect(toapisImageContract(key)).toMatch(/^[a-f0-9]{64}$/);
		expect(toapisImageContract(key)).not.toBe(imageContract(poyo));
		const row = toapisQueueRowFor(key);
		if (!row) throw new Error(model);
		const draft = { ...createDerivedDraft(row), prompt: "Morning light" };
		const request = buildToapisDerivedTemplate(row, draft);
		expect(request.url).toBe("https://api.toapis.com/v1/images/generations");
		expect(request.body).toMatchObject({ model, prompt: draft.prompt, disable_nsfw: false });
		expect(request.body).not.toHaveProperty("input");
		for (const [name, value] of Object.entries(draft.options))
			expect(request.body).toHaveProperty(name, value);
	});
}

test("H3 Review resolves both schemas and refuses an over-bound custom ratio", async () => {
	const { parseDerivedRequest } = await import("../../services/queue/derived");
	const key = {
		provider: "toapis",
		route: "POST /v1/images/generations",
		model: "minimax-h3-image",
		operation: "text-to-image",
	} as const;
	const row = toapisQueueRowFor(key);
	if (!row) throw new Error("Missing H3");
	const draft = createDerivedDraft(row, "Morning light");
	const body = (ratio: string) => ({
		operationKey: key,
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
		draft: { ...draft, options: { ...draft.options, aspect_ratio: ratio } },
	});
	expect(parseDerivedRequest(body("7:5"))?.request?.body).toMatchObject({
		model: key.model,
		aspect_ratio: "7:5",
	});
	expect(parseDerivedRequest(body("4:1"))).toBeNull();
});

test("derived prices use the model's exact ToAPIs billing dimensions and reference terms", async () => {
	const { loadBundledPricing } = await import("../../services/pricing/studio-feeds");
	const { estimateDerivedPrice } = await import("../../../shared/pricing/derived-estimate");
	const feed = await loadBundledPricing("toapis");
	if (feed?.provider !== "toapis") throw new Error("Missing bundled ToAPIs feed");
	const feeds = { toapis: feed };
	const at = Date.parse(feed.observedAt) + 1;
	function quote(model: string, input: Record<string, unknown>) {
		const key = {
			provider: "toapis",
			route: "POST /v1/images/generations",
			operation: "text-to-image",
			model,
		} as const;
		const row = toapisQueueRowFor(key);
		if (!row) throw new Error(model);
		return estimateDerivedPrice(feeds, row, input, at);
	}
	expect(quote("flux-2-pro", { metadata: { resolution: "2K" } })).toMatchObject({
		status: "known",
		unit: "toapis_credit",
		usd: { perRequest: "0.035" },
	});
	expect(
		quote("flux-2-pro", { metadata: { resolution: "2K" }, image_urls: ["https://example.com/a"] }),
	).toMatchObject({ status: "unknown" });
	expect(quote("gemini-nano-banana-3", { n: 1, metadata: { resolution: "1K" } })).toMatchObject({
		status: "unknown",
		advertisedUnitRate: { unit: "delivered-image", usd: "0.02" },
	});
	expect(quote("kling-image-4.0", { resolution: "8KX" })).toMatchObject({ status: "unknown" });
	expect(
		quote("gemini-3.1-flash-image-preview", { metadata: { resolution: "2K", grounding: "web" } }),
	).toMatchObject({ status: "unknown" });
	expect(quote("grok-image-2.0", { resolution: "1k", quality: "medium" })).toMatchObject({
		status: "known",
		usd: { perRequest: "0.048" },
	});
	expect(quote("grok-image-2.0", { resolution: "1k" })).toMatchObject({ status: "unknown" });
});

test("Nano Banana 3 Official has neither text nor edit admission on the current origin", () => {
	for (const operation of ["text-to-image", "reference-image-edit"] as const) {
		const key = {
			provider: "toapis",
			route: "POST /v1/images/generations",
			model: "gemini-nano-banana-3-official",
			operation,
		} as const;
		expect(toapisQueueRowFor(key)).toBeUndefined();
		expect(toapisSchemas(key)).toBeUndefined();
		expect(toapisImageContract(key)).toBeUndefined();
	}
});

test("Nano Banana 3 Standard admits text and reference edits", async () => {
	const { parseDerivedRequest, validDerivedBody } = await import("../../services/queue/derived");
	const model = "gemini-nano-banana-3";
	const key = { provider: "toapis", route: "POST /v1/images/generations", model } as const;
	for (const operation of ["text-to-image", "reference-image-edit"] as const) {
		const operationKey = { ...key, operation };
		const row = toapisQueueRowFor(operationKey);
		if (!row) throw new Error(`Missing ${model} ${operation}`);
		const edit = operation === "reference-image-edit";
		const image_urls = Array.from(
			{ length: 14 },
			(_, index) => `https://images.example.com/${index}.webp`,
		);
		const draft = {
			...createDerivedDraft(row, "Morning light"),
			...(edit && { references: image_urls.map((url) => ({ kind: "url" as const, url })) }),
		};
		const request = { draft, operationKey, count: 1, retryLimit: 0, acceptUnknown: true };
		const outgoing = parseDerivedRequest(request)?.request;
		const schemas = toapisSchemas(operationKey);
		if (outgoing?.url !== "https://api.toapis.com/v1/images/generations" || !schemas)
			throw new Error(`Invalid default for ${model} ${operation}`);
		const body = {
			model,
			prompt: draft.prompt,
			size: edit ? "auto" : "1:1",
			background: "auto",
			output_format: "png",
			n: 1,
			disable_nsfw: false,
			metadata: {
				resolution: "4K",
				grounding: "none",
				thinkingConfig: { thinkingLevel: "auto" },
				...(edit && { media_resolution: "ultra_high" }),
			},
			...(edit && { image_urls }),
		};
		expect<unknown>(outgoing.body).toEqual(body);
		const personGeneration = "metadata.personGeneration";
		const withOptions = (options: DerivedDraft["options"]) =>
			parseDerivedRequest({
				...request,
				draft: { ...draft, options: { ...draft.options, ...options } },
			});
		for (const background of ["auto", "opaque", "transparent"]) {
			for (const output_format of ["png", "jpeg"]) {
				const options = { background, output_format };
				const candidate = { ...outgoing, body: { ...body, ...options } };
				const allowed = background !== "transparent" || output_format === "png";
				expect(withOptions(options)?.request?.body).toEqual(allowed ? candidate.body : undefined);
				expect(validDerivedBody(operationKey, schemas, candidate)).toBe(allowed);
			}
		}
		for (const thinkingLevel of ["min", "medium", "high"]) {
			const choices = { "metadata.thinkingConfig": thinkingLevel };
			expect(withOptions(choices)?.request?.body).toEqual({
				...body,
				metadata: { ...body.metadata, thinkingConfig: { thinkingLevel } },
			});
		}
		for (const media_resolution of ["low", "medium", "high", "ultra_high"]) {
			const detail = withOptions({ "metadata.media_resolution": media_resolution });
			if (edit)
				expect(detail?.request?.body).toEqual({
					...body,
					metadata: { ...body.metadata, media_resolution },
				});
			else expect(detail).toBeNull();
		}
		for (const choice of ["ALLOW_ALL", "ALLOW_ADULT", "ALLOW_NONE"])
			expect(withOptions({ [personGeneration]: choice })).toBeNull();
		const refusedOptions: DerivedDraft["options"][] = [
			{ "metadata.resolution": "8K" },
			{ size: "9:21" },
			{ size: "1024x1024" },
			{ background: "solid" },
			{ "metadata.thinkingConfig": "minimal" },
			{ "metadata.thinkingConfig": { thinkingLevel: "high" } },
			{ "metadata.thinkingConfig.thinkingLevel": "medium" },
			{ "metadata.grounding": "both" },
			{ "metadata.media_resolution": "4K" },
			{ output_format: "jpg" },
			{ output_format: "svg" },
			{ output_format: "webp" },
			{ [personGeneration]: "everyone" },
		];
		for (const options of refusedOptions) expect(withOptions(options)).toBeNull();
		if (edit) {
			expect<unknown>(withOptions({ size: "16:9" })?.request?.body).toEqual({
				...body,
				size: "16:9",
			});
			expect(row.references?.file?.maxBytes).toBe(20_000_000);
			expect(parseDerivedRequest({ ...request, draft: { ...draft, references: [] } })).toBeNull();
			expect(
				parseDerivedRequest({
					...request,
					draft: {
						...draft,
						references: [
							...(draft.references ?? []),
							{ kind: "url", url: "https://images.example.com/extra.png" },
						],
					},
				}),
			).toBeNull();
		}
		const invalidThinking: DerivedDraft["options"][string][] = [
			"high",
			null,
			{},
			{ thinkingLevel: "minimal" },
			{ thinkingLevel: "high", includeThoughts: false },
			{ thinkingLevel: ["min"] },
		];
		for (const thinkingConfig of invalidThinking)
			expect(
				validDerivedBody(operationKey, schemas, {
					...outgoing,
					body: { ...body, metadata: { ...body.metadata, thinkingConfig } },
				}),
			).toBe(false);
		for (const key of ["grounding", "thinkingConfig", ...(edit ? ["media_resolution"] : [])]) {
			const metadata: DerivedDraft["options"] = { ...body.metadata };
			delete metadata[key];
			expect(
				validDerivedBody(operationKey, schemas, { ...outgoing, body: { ...body, metadata } }),
			).toBe(false);
		}
		const missing = { ...outgoing.body };
		delete missing.output_format;
		expect(validDerivedBody(operationKey, schemas, { ...outgoing, body: missing })).toBe(false);
		const injections: DerivedDraft["options"][] = [
			{ n: 2 },
			{ n: "1" },
			...(!edit ? [{ image_urls: [image_urls[0]] }] : []),
			{ task: "svg_layering" },
			{ task: "upscale" },
			{ mask_url: image_urls[0] },
			{ previous_task_id: "tsk_img_earlier" },
			{ client_business_id: "local_id" },
			{ metadata: { ...body.metadata, personGeneration: "ALLOW_ADULT" } },
			{ metadata: { ...body.metadata, imageOutputOptions: { mimeType: "image/jpeg" } } },
		];
		for (const injection of injections)
			expect(
				validDerivedBody(operationKey, schemas, {
					...outgoing,
					body: { ...outgoing.body, ...injection },
				}),
			).toBe(false);
		for (const forbidden of ["mask-image-edit", "image-upscaling", "text-to-svg"])
			expect(
				parseDerivedRequest({
					...request,
					operationKey: { ...key, operation: forbidden },
					draft: { ...draft, operation: forbidden },
				}),
			).toBeNull();
	}
});

test.each(["gpt-image-2.6-flare", "gpt-image-2.6-sunburst"])(
	"%s sends Auto size by default for a public reference",
	async (model) => {
		const { parseDerivedRequest } = await import("../../services/queue/derived");
		const operationKey = {
			provider: "toapis",
			route: "POST /v1/images/generations",
			model,
			operation: "reference-image-edit",
		} as const;
		const row = toapisQueueRowFor(operationKey);
		if (!row) throw new Error(model);
		const url = "https://images.example.com/orchard.png";
		const draft = {
			...createDerivedDraft(row, "Morning light"),
			references: [{ kind: "url" as const, url }],
		};
		const request = { draft, operationKey, count: 1, retryLimit: 0, acceptUnknown: true };
		expect(parseDerivedRequest(request)?.request?.body).toMatchObject({
			size: "auto",
			image_urls: [url],
		});
	},
);

test("Seedream 5.0 pins its model and one output for 1–14 references, including edits with web search", async () => {
	const { parseDerivedRequest, validDerivedBody } = await import("../../services/queue/derived");
	const model = "doubao-seedream-5-0";
	const operationKey = {
		provider: "toapis",
		route: "POST /v1/images/generations",
		model,
		operation: "reference-image-edit",
	} as const;
	const row = toapisQueueRowFor(operationKey);
	const schemas = toapisSchemas(operationKey);
	if (!row || !schemas) throw new Error(model);
	expect(row.references).toMatchObject({ min: 1, max: 14, localMax: 14 });
	const draft = createDerivedDraft(row, "Morning light");
	const edit = (count: number, options: DerivedDraft["options"] = {}) =>
		parseDerivedRequest({
			operationKey,
			count: 1,
			retryLimit: 0,
			acceptUnknown: true,
			draft: {
				...draft,
				options: { ...draft.options, ...options },
				references: Array.from({ length: count }, (_, i) => ({
					kind: "url",
					url: `https://images.example.com/${i}.png`,
				})),
			},
		});
	for (const n of [0, 15]) expect(edit(n)).toBeNull();
	expect(edit(1)?.request?.body).toMatchObject({ model, n: 1 });
	const request = edit(14, { seed: 2147483647, "metadata.tools": "web_search" })?.request;
	if (request?.url !== "https://api.toapis.com/v1/images/generations") throw new Error(model);
	expect(request.body).toEqual({
		model,
		prompt: "Morning light",
		size: "1:1",
		n: 1,
		seed: 2147483647,
		disable_nsfw: false,
		image_urls: Array.from({ length: 14 }, (_, i) => `https://images.example.com/${i}.png`),
		metadata: {
			resolution: "3K",
			output_format: "png",
			watermark: false,
			tools: [{ type: "web_search" }],
		},
	});
	const changes: DerivedDraft["options"][] = [
		{ model: "doubao-seedream-5-0-lite" },
		{ n: 2 },
		{ disable_nsfw: true },
	];
	for (const change of changes)
		expect(
			validDerivedBody(operationKey, schemas, { ...request, body: { ...request.body, ...change } }),
		).toBe(false);
});

test("all 67 ToAPIs image rows accept their start, reject unknown options and queue on their own route", async () => {
	const { toapisQueueRows } = await import("../../../shared/media-catalog/image-queue");
	const { queueImageRows } = await import("../../../shared/media-catalog/picker");
	const { parseDerivedRequest } = await import("../../services/queue/derived");
	const queued = queueImageRows.filter((row) => row.provider === "toapis").map((row) => row.model);
	expect(toapisQueueRows).toHaveLength(67);
	for (const row of toapisQueueRows) {
		const draft = {
			...createDerivedDraft(row, "Morning light"),
			...(row.references && {
				references: [{ kind: "url" as const, url: "https://images.example.com/ref.png" }],
			}),
		};
		const request = { draft, operationKey: row.key, count: 1, retryLimit: 0, acceptUnknown: false };
		expect(parseDerivedRequest(request)?.request?.body.model).toBe(row.key.model);
		expect(
			parseDerivedRequest({
				...request,
				draft: { ...draft, options: { ...draft.options, unknown: true } },
			}),
		).toBeNull();
		expect(queued).toContain(row.key.model);
	}
});

test("Kling Image 4.0 offers Images 1–9 from one image, and only one image has a known price", async () => {
	const { toapisAdmittedPages } = await import("../../../shared/media-catalog/toapis/descriptors");
	const { loadBundledPricing } = await import("../../services/pricing/studio-feeds");
	const { estimateDerivedPrice } = await import("../../../shared/pricing/derived-estimate");
	const feed = await loadBundledPricing("toapis");
	if (feed?.provider !== "toapis") throw new Error("Missing bundled ToAPIs feed");
	const at = Date.parse(feed.observedAt) + 1;
	const page = toapisAdmittedPages.find((page) => page.models.includes("kling-image-4.0"));
	// Line 65: "Accepts an integer from `1` to `9` (default `1`). Omit this field to generate 1 image".
	expect(page?.fields.find((field) => field.wire === "n")).toMatchObject({ min: 1, max: 9 });
	for (const operation of ["text-to-image", "reference-image-edit"] as const) {
		const key = {
			provider: "toapis",
			route: "POST /v1/images/generations",
			model: "kling-image-4.0",
			operation,
		} as const;
		const row = toapisQueueRowFor(key);
		if (!row) throw new Error(operation);
		// One output by default (owner decision, 2026-12-09): a new draft sends one image.
		const draft = createDerivedDraft(row, "Ceramic mugs");
		const { body } = buildToapisDerivedTemplate(row, draft);
		expect(body).toHaveProperty("n", 1);
		expect(toapisSchemas(key)?.top.catalog.schema).toMatchObject({
			properties: { n: { type: "integer", minimum: 1, maximum: 9 } },
		});
		if (operation === "text-to-image") {
			expect(estimateDerivedPrice({ toapis: feed }, row, body, at)).toMatchObject({
				status: "known",
			});
			// The guide documents settlement per delivered image (`generation.md:98`), but its quote
			// covers one result, so more images have no local estimate rather than undocumented billing.
			const three = buildToapisDerivedTemplate(row, {
				...draft,
				options: { ...draft.options, n: 3 },
			}).body;
			expect(estimateDerivedPrice({ toapis: feed }, row, three, at)).toEqual({
				status: "unknown",
				reason: "count-unestimated",
				maxAttempts: 1,
			});
		}
	}
});

test("a Seedream sequential set never reuses G10c's per-request quote for one image (T3)", async () => {
	const { loadBundledPricing } = await import("../../services/pricing/studio-feeds");
	const { estimateDerivedPrice } = await import("../../../shared/pricing/derived-estimate");
	const feed = await loadBundledPricing("toapis");
	if (feed?.provider !== "toapis") throw new Error("Missing bundled ToAPIs feed");
	const at = Date.parse(feed.observedAt) + 1;
	const model = "doubao-seedream-5-0";
	const key = (operation: "text-to-image" | "sequential-image-set") =>
		({ provider: "toapis", route: "POST /v1/images/generations", model, operation }) as const;
	const text = toapisQueueRowFor(key("text-to-image"));
	const set = toapisQueueRowFor(key("sequential-image-set"));
	if (!text || !set) throw new Error(model);
	const one = buildToapisDerivedTemplate(text, createDerivedDraft(text, "Orchard")).body;
	// pricing/v1/toapis.json lists one flat USD rate for this exact ID, per request.
	expect(estimateDerivedPrice({ toapis: feed }, text, one, at)).toMatchObject({
		status: "known",
		usd: { perRequest: "0.0315" },
	});
	for (const n of [2, 15]) {
		const draft = createDerivedDraft(set, "Orchard");
		const body = buildToapisDerivedTemplate(set, {
			...draft,
			options: { ...draft.options, n },
		}).body;
		expect(estimateDerivedPrice({ toapis: feed }, set, body, at)).toEqual({
			status: "unknown",
			reason: "count-unpriced",
			maxAttempts: 1,
		});
		// Even a body whose count reads one stays unknown once the sequential mode is on.
		expect(
			estimateDerivedPrice({ toapis: feed }, text, { ...one, metadata: body.metadata }, at),
		).toMatchObject({ status: "unknown", reason: "count-unpriced" });
	}
});
