import { expect, test } from "bun:test";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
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
		expect(request.url).toBe("https://toapis.com/v1/images/generations");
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
	for (const model of ["doubao-seedream-4-0", "doubao-seedream-4-5", "doubao-seedream-5-0"]) {
		const key = (operation: "text-to-image" | "sequential-image-set") =>
			({ provider: "toapis", route: "POST /v1/images/generations", model, operation }) as const;
		const text = toapisQueueRowFor(key("text-to-image"));
		const set = toapisQueueRowFor(key("sequential-image-set"));
		if (!text || !set) throw new Error(model);
		const one = buildToapisDerivedTemplate(text, createDerivedDraft(text, "Orchard")).body;
		// The same request for one image has a known per-request price.
		expect(estimateDerivedPrice({ toapis: feed }, text, one, at)).toMatchObject({
			status: "known",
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
	}
});
