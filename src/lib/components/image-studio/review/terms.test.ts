import { expect, test } from "bun:test";
import { derivedWording } from "#lib/shared/image-studio/catalog-review.ts";
import { createDerivedDraft, type DerivedDraft } from "#lib/shared/image-studio/derived.ts";
import { buildDerivedFor, derivedPricedInput } from "#lib/shared/image-studio/derived-request.ts";
import { geminiOutput } from "#lib/shared/media-catalog/gemini-output.ts";
import { geminiThinking } from "#lib/shared/media-catalog/gemini-thinking.ts";
import { queueRowFor } from "#lib/shared/media-catalog/image-queue.ts";
import type { ImageQueueRow } from "#lib/shared/media-catalog/queue-row.ts";
import { estimateDerivedPrice } from "#lib/shared/pricing/derived-estimate.ts";
import { decodeToapisPricingFeed } from "#lib/shared/pricing/toapis-feed.ts";
import { toapisFeed, toapisSnapshot } from "../../../../../tests/fixtures/toapis-feed";
import { hasDisclosure, type ReviewTerms } from "./terms";

test.each(["text-to-image", "reference-image-edit", "sequential-image-set"] as const)(
	"Seedream %s web search requires the signed note, unknown price and consent",
	(operation) => {
		const row = queueRowFor({
			provider: "toapis",
			model: "doubao-seedream-5-0",
			route: "POST /v1/images/generations",
			operation,
		});
		if (!row) throw new Error("Missing Seedream 5.0.");
		const draft = createDerivedDraft(row, "Morning mist");
		const omitted = derivedWording(row, draft.options);
		draft.options["metadata.tools"] = "web_search";
		const input = { draft, operationKey: row.key, count: 1, retryLimit: 0 };
		const bound = derivedWording(row, draft.options, operation === "text-to-image" ? 0 : 1);
		if (operation !== "text-to-image") {
			expect(bound.samePath).toContain("references, including any uploaded files,");
			expect(bound.samePath).toContain("who receives them");
			expect(omitted.samePath).not.toContain("queries");
		}
		expect(bound.priceConsent).toBeUndefined();
		const terms: ReviewTerms = {
			token: "review",
			quote: { status: "unknown", reason: "unsupported-input", maxAttempts: 1 },
			requiresConsent: true,
			wording: bound,
		};
		expect(hasDisclosure(input, terms, row, bound)).toBe(true);
		for (const wording of [
			omitted,
			{ ...bound, priceNotes: undefined },
			{ ...bound, priceNotes: [] },
			{ ...bound, priceNotes: ["Stale note"] },
			{ ...bound, samePath: operation === "text-to-image" ? "Old evidence" : omitted.samePath },
			{ ...bound, priceConsent: "Other consent" },
		])
			expect(hasDisclosure(input, { ...terms, wording }, row, bound)).toBe(false);
		expect(hasDisclosure(input, { ...terms, requiresConsent: false }, row, bound)).toBe(false);
		for (const quote of [
			undefined,
			{ status: "known", perRequest: "6.3" },
			{ ...terms.quote, advertisedUnitRate: { unit: "delivered-image" } },
		])
			expect(hasDisclosure(input, { ...terms, quote } as ReviewTerms, row, bound)).toBe(false);
	},
);

function feedQuote(row: ImageQueueRow, draft: DerivedDraft, tier: Record<string, string> = {}) {
	const { model } = row.key;
	const feed = decodeToapisPricingFeed(
		toapisFeed({
			...toapisSnapshot,
			models: {
				...toapisSnapshot.models,
				[model]: {
					source: model.replaceAll(".", "-"),
					unit: "request",
					cacheAgeSeconds: null,
					receiptDelaySeconds: 0,
					references: { covered: draft.references?.length ?? 0 },
				},
			},
			rates: [...toapisSnapshot.rates, { model, tier, usd: "0.061" }],
		}),
	);
	if (!feed) throw new Error("Invalid ToAPIs feed.");
	return estimateDerivedPrice(
		{ toapis: feed },
		row,
		derivedPricedInput(buildDerivedFor(row, draft)),
		Date.parse(feed.observedAt) + 1000,
	);
}

function knownQuote(row: ImageQueueRow, draft: DerivedDraft, tier: Record<string, string> = {}) {
	const quote = feedQuote(row, draft, tier);
	expect(quote.status).toBe("known");
	return quote;
}

test.each(["text-to-image", "reference-image-edit"] as const)(
	"Muse Image 2 %s rejects stale Auto terms and missing consent",
	(operation) => {
		const row = queueRowFor({
			provider: "toapis",
			model: "muse-image-2",
			route: "POST /v1/images/generations",
			operation,
		});
		if (!row) throw Error("Missing Muse Image 2");
		const draft = createDerivedDraft(row, "Morning mist");
		if (row.references)
			draft.references = [{ kind: "url", url: "https://media.example.org/image.png" }];
		const input = { draft, operationKey: row.key, count: 1, retryLimit: 0 };
		const preset = derivedWording(row, draft.options);
		draft.options.size = "auto";
		const bound = derivedWording(row, draft.options);
		const smaller = derivedWording(row, { ...draft.options, resolution: "1K" });
		const terms: ReviewTerms = {
			token: "review",
			quote: { status: "unknown", reason: "rate-unavailable", maxAttempts: 1 },
			requiresConsent: true,
			wording: bound,
		};
		expect(hasDisclosure(input, terms, row, bound)).toBeTrue();
		const quote = knownQuote(row, draft, { resolution: "2K" });
		const priced = { ...terms, quote, requiresConsent: false };
		expect(hasDisclosure(input, priced, row, bound)).toBeTrue();
		expect(hasDisclosure(input, { ...priced, wording: preset }, row, bound)).toBeFalse();
		expect(hasDisclosure(input, { ...terms, quote }, row, bound)).toBeFalse();
		if (row.references) {
			// A pending file selects the upload route before it has a stage descriptor.
			const pending = { ...input, files: [] };
			const upload = { ...terms, quote, editDisclosure: ["Upload files"] };
			expect(hasDisclosure(pending, upload, row, bound)).toBeTrue();
			expect(hasDisclosure(pending, { ...upload, requiresConsent: false }, row, bound)).toBeFalse();
		}
		if (bound.edit)
			for (const edit of [
				{ ...bound.edit, order: "Use @Image1 through @Image10" },
				{ ...bound.edit, limit: "This model takes 1–10 references." },
			]) {
				expect(
					hasDisclosure(input, { ...terms, wording: { ...bound, edit } }, row, bound),
				).toBeFalse();
			}
		for (const stale of [
			{ wording: preset },
			{ wording: smaller },
			{ wording: { ...bound, priceNotes: [] } },
			{ wording: { ...bound, samePath: "Old evidence" } },
			{ requiresConsent: false },
		])
			expect(hasDisclosure(input, { ...terms, ...stale }, row, bound)).toBeFalse();
	},
);

test("Muse custom billing follows the longer edge and refuses a generic request rate", () => {
	const row = queueRowFor({
		provider: "toapis",
		model: "muse-image-2",
		route: "POST /v1/images/generations",
		operation: "text-to-image",
	});
	if (!row) throw Error("Missing Muse Image 2");
	const draft = createDerivedDraft(row, "Morning mist");
	const known = knownQuote(row, draft);
	const input = { draft, operationKey: row.key, count: 1, retryLimit: 0 };
	for (const [size, tier] of [
		["1536x900", "1K"],
		["900x1536", "1K"],
		["1537x900", "2K"],
		["900x1537", "2K"],
	]) {
		draft.options = { size };
		const bound = derivedWording(row, draft.options);
		const quote = feedQuote(row, draft);
		expect(quote.status).toBe("unknown");
		expect(bound.priceNotes).toContain(`Requested size ${size}. Billing tier ${tier}.`);
		const terms = { token: "review", quote, requiresConsent: true, wording: bound };
		expect(hasDisclosure(input, terms, row, bound)).toBeTrue();
		expect(
			hasDisclosure(input, { ...terms, quote: known, requiresConsent: false }, row, bound),
		).toBeFalse();
	}
});

test("a Gemini Review cannot authorize a different format, omitted quality or older evidence", () => {
	const row = queueRowFor({
		provider: "toapis",
		model: "gemini-3.1-flash-image-official",
		route: "POST /v1/images/generations",
		operation: "text-to-image",
	});
	if (!row) throw new Error("Missing Gemini 3.1 Flash Official.");
	const draft = createDerivedDraft(row, "Morning mist");
	const input = { draft, operationKey: row.key, count: 1, retryLimit: 0 };
	const jpeg = { ...draft.options, [geminiOutput.mime]: "image/jpeg" };
	draft.options = { ...jpeg, [geminiOutput.quality]: 0 };
	const bound = derivedWording(row, draft.options);
	const terms: ReviewTerms = {
		token: "review",
		quote: { status: "unknown", reason: "missing-feed", maxAttempts: 1 },
		requiresConsent: true,
		wording: bound,
	};
	expect(hasDisclosure(input, terms, row, bound)).toBe(true);
	for (const wording of [
		derivedWording(row, jpeg),
		derivedWording(row, { ...jpeg, [geminiOutput.quality]: 1 }),
		derivedWording(row, { [geminiOutput.mime]: "image/webp" }),
		{ ...bound, samePath: "Old evidence" },
		{ ...bound, output: undefined },
	])
		expect(hasDisclosure(input, { ...terms, wording }, row, bound)).toBe(false);
});

test.each(["text-to-image", "reference-image-edit"] as const)(
	"%s rejects missing, stale or mismatched thinking terms, including omission",
	(operation) => {
		const row = queueRowFor({
			provider: "toapis",
			model: "gemini-3.1-flash-image-official",
			route: "POST /v1/images/generations",
			operation,
		});
		if (!row) throw new Error("Missing Gemini 3.1 Flash Official.");
		const draft = createDerivedDraft(row, "Morning mist");
		if (row.references)
			draft.references = [{ kind: "url", url: "https://media.example.org/image.png" }];
		const input = { draft, operationKey: row.key, count: 1, retryLimit: 0 };
		const variants = [
			draft.options,
			{ ...draft.options, [geminiThinking.level]: "HIGH" },
			{ ...draft.options, [geminiThinking.budget]: 0 },
		];
		for (const options of variants) {
			draft.options = options;
			const bound = derivedWording(row, options);
			const terms: ReviewTerms = {
				token: "review",
				quote: { status: "unknown", reason: "missing-feed", maxAttempts: 1 },
				requiresConsent: true,
				wording: bound,
			};
			expect(hasDisclosure(input, terms, row, bound)).toBe(true);
			for (const wording of [
				{ ...bound, thinking: undefined },
				{ ...bound, samePath: "Old evidence" },
				...variants.filter((other) => other !== options).map((other) => derivedWording(row, other)),
			])
				expect(hasDisclosure(input, { ...terms, wording }, row, bound)).toBe(false);
		}
	},
);

test("2.5 Flash requires the signed safety choices even with a known price", () => {
	const row = queueRowFor({
		provider: "toapis",
		model: "gemini-2.5-flash-image-official",
		route: "POST /v1/images/generations",
		operation: "text-to-image",
	});
	if (!row) throw new Error("Missing Gemini 2.5 Flash Official.");
	const draft = createDerivedDraft(row, "Morning mist");
	const omitted = derivedWording(row, draft.options);
	draft.options["metadata.safetySettings.HARM_CATEGORY_HARASSMENT.threshold"] =
		"BLOCK_LOW_AND_ABOVE";
	const bound = derivedWording(row, draft.options);
	const input = { draft, operationKey: row.key, count: 1, retryLimit: 0 };
	const quote = knownQuote(row, draft);
	const terms = { token: "review", quote, requiresConsent: false, wording: bound };
	expect(hasDisclosure(input, terms, row, bound)).toBe(true);
	expect(bound.safety).toContain("Harassment — BLOCK_LOW_AND_ABOVE");
	expect(omitted.safety).toContain("No safety settings sent.");
	for (const wording of [omitted, { ...bound, safety: undefined }, { ...bound, d4: [] }])
		expect(hasDisclosure(input, { ...terms, wording }, row, bound)).toBe(false);
});

test("localized Review refuses stale mask guidance, overwritten disclosures and missing approvals", () => {
	const ordinary = queueRowFor({
		provider: "poyo",
		model: "ideogram-v4.6-edit",
		route: "POST /api/generate/submit",
		operation: "reference-image-edit",
	});
	if (!ordinary) throw Error("Missing ordinary Ideogram edit");
	const row = queueRowFor({ ...ordinary.key, operation: "localized-mask-image-edit" });
	if (!row) throw Error("Missing localized Ideogram edit");
	const draft = createDerivedDraft(row, "Paint the gate");
	const input = { draft, operationKey: row.key, count: 1, retryLimit: 0 };
	const bound = derivedWording(row, draft.options, 2);
	const terms: ReviewTerms = {
		token: "review",
		quote: { status: "unknown", reason: "rate-unavailable", maxAttempts: 1 },
		requiresConsent: true,
		requiresAcknowledgement: true,
		wording: bound,
	};
	expect(hasDisclosure(input, terms, row, bound)).toBeTrue();
	for (const stale of [
		{ wording: derivedWording(ordinary, draft.options, 2) },
		{ wording: { ...bound, priceNotes: [] } },
		{ editDisclosure: ["Upload files"] },
		{ requiresConsent: false },
		{ requiresAcknowledgement: false },
	])
		expect(hasDisclosure(input, { ...terms, ...stale }, row, bound)).toBeFalse();
});

test("only plain O3 text may leave out edit terms", () => {
	const text = queueRowFor({
		provider: "poyo",
		model: "kling-o3-image",
		route: "POST /api/generate/submit",
		operation: "text-to-image",
	});
	const edit = queueRowFor({
		provider: "poyo",
		model: "kling-o3-image-edit",
		route: "POST /api/generate/submit",
		operation: "reference-image-edit",
	});
	if (!text || !edit) throw new Error("Missing Kling O3.");
	const check = (row: typeof text, elementViews?: number[]) => {
		const draft = createDerivedDraft(row, "A crane at dusk");
		const bound = derivedWording(row, draft.options, elementViews ? 2 : 0, false, elementViews);
		const { edit: _edit, ...without } = bound;
		const terms: ReviewTerms = {
			token: "review",
			quote: { status: "unknown", reason: "unsupported-input", maxAttempts: 1 },
			requiresConsent: true,
			wording: without,
		};
		const input = { draft, operationKey: row.key, count: 1, retryLimit: 0 };
		return [hasDisclosure(input, terms, row, without), hasDisclosure(input, terms, row, bound)];
	};
	expect(check(text)).toEqual([true, true]);
	expect(check(text, [2])).toEqual([true, false]);
	// Losing the browser's own terms as well opens no other row.
	expect(check(edit)).toEqual([false, false]);
});

test("Nano follow-ups require the exact parent notice and fresh unknown-cost consent", () => {
	const row = queueRowFor({
		provider: "toapis",
		model: "gemini-nano-banana-2.1-official",
		route: "POST /v1/images/generations",
		operation: "text-to-image",
	});
	if (!row) throw new Error("Missing Nano Banana 2.1 Official.");
	const id = "13349cb7-ee19-45af-92ad-22227fe4a9a7";
	const draft = createDerivedDraft(row, "Morning mist");
	draft.options["metadata.grounding"] = "web";
	const input = {
		draft: { ...draft, continues: id },
		operationKey: row.key,
		count: 1,
		retryLimit: 0,
	};
	const bound = derivedWording(row, draft.options, 0);
	const terms: ReviewTerms = {
		token: "review",
		quote: { status: "unknown", reason: "unsupported-input", maxAttempts: 1 },
		requiresConsent: true,
		notice: `Continues job ${id}. After Queue, Siluet checks whether ToAPIs still allows a follow-up. ToAPIs uses earlier conversation context even if you removed local copies. Earlier settings may carry over. This request may incur a new charge. How ToAPIs bills earlier turns is unknown.`,
		wording: bound,
	};
	expect(hasDisclosure(input, terms, row, bound)).toBeTrue();
	for (const change of [
		{ notice: undefined },
		{ notice: terms.notice?.replace(id, "other") },
		{ requiresConsent: false },
		{ quote: undefined },
		{ wording: { ...bound, priceNotes: [] } },
	])
		expect(hasDisclosure(input, { ...terms, ...change } as ReviewTerms, row, bound)).toBeFalse();
	expect(hasDisclosure({ ...input, draft }, terms, row, bound)).toBeFalse();
});
