import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { deriveRows } from "../../../../../scripts/media-catalog/derive";
import { queueRow, rowSchemas, shippedRow } from "../../../../../scripts/media-catalog/queue-build";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import g7c from "../../../../../tests/fixtures/poyo-g7c.json";
import { derivedWording, reviewGuidance } from "../../../shared/image-studio/catalog-review";
import { createDerivedDraft, validateDerivedDraft } from "../../../shared/image-studio/derived";
import { slotPlaceholder } from "../../../shared/image-studio/file-edit";
import { imageCountFor } from "../../../shared/media-catalog/image-counts";
import type { ImageQueueRow } from "../../../shared/media-catalog/queue-row";
import {
	estimateCatalogPrice,
	estimateDerivedPrice,
} from "../../../shared/pricing/derived-estimate";
import { pricingMaxAgeMs } from "../../../shared/pricing/feed";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { decodePoyoPricingFeed } from "../../../shared/pricing/poyo-feed";
import { openInstallation } from "../../db/installation";
import { providerStore } from "../../db/provider-store";
import { reviewManualProblem } from "../../providers/poyo/review-manuals";
import currentPins from "../../providers/poyo/review-manuals.json";
import { resolveImage } from "../file-edit/image/resolution";
import {
	parseDerivedRequest,
	recheckImageEvidence,
	resolveDerived,
	validDerivedBody,
} from "./derived";
import { createSubmissionQueue } from "./submission";

const key = {
	provider: "poyo",
	model: "ideogram-v4.6-edit",
	route: "POST /api/generate/submit",
	operation: "localized-mask-image-edit",
} as const;
const source = "https://media.example.org/photo.jpg?sig=x%2By&v=1&v=2#view";
const mask = "https://media.example.org/mask.png";
const guides = [
	"https://guide.example.org/c",
	"https://guide.example.org/a",
	"https://guide.example.org/b",
];
const link = (url: string) => ({ kind: "url", url }) as const;
const options = { quality: "medium", size: "auto", n: 1 };
const draft = {
	model: key.model,
	operation: key.operation,
	prompt: "Paint the gate",
	options,
	references: [link(source), link(mask)],
};
const body = { operationKey: key, draft, count: 1, retryLimit: 0, acceptUnknown: false };
const input = {
	prompt: "Paint the gate",
	quality: "medium",
	size: "auto",
	context_window: "auto",
	edit_precision: "high",
	image_urls: [source],
	mask_url: mask,
	n: 1,
};
const wire = {
	method: "POST",
	url: "https://api.poyo.ai/api/generate/submit",
	body: { model: key.model, input },
} as const;
const model = deriveRows().find((row) => row.model === key.model);
if (!model) throw new Error("Missing Ideogram inputs");
const schemas = rowSchemas(model);

const built = queueRow(model, key.operation);
if (typeof built === "string") throw new Error(built);
// Exercise the offline candidate without adding it to the public queue projection.
const row = shippedRow(built) as ImageQueueRow;
const rows = { row: () => row, schemas: () => schemas };
const contracts = () => built.contract;

test("localized shape accepts only the 4.6 key and distinct public links even before a claim lookup", () => {
	expect(parseDerivedRequest(body, "submit")?.draft).toEqual(draft);
	for (const invalid of [
		{ references: [link(source)] },
		{ references: [...draft.references, link(guides[0])] },
		{ guides: [...guides, "https://guide.example.org/d"].map(link) },
		{ guides: [link("https://MEDIA.example.org:443/mask.png")] },
		{ references: [link(source), link(source.replace("#view", "#mask"))] },
		{ guides: [link(slotPlaceholder(3))] },
		{ references: [link(source), { kind: "file" }] },
		{ references: [link("http://127.0.0.1/a"), link(mask)] },
		{ references: [link(source), link("data:image/png;base64,AAAA")] },
	]) {
		expect(parseDerivedRequest({ ...body, draft: { ...draft, ...invalid } }, "submit")).toBeNull();
	}
	const other = "ideogram-v4.5-edit";
	expect(
		parseDerivedRequest(
			{ ...body, operationKey: { ...key, model: other }, draft: { ...draft, model: other } },
			"submit",
		),
	).toBeNull();
});

test("the file resolver refuses a localized request even if all its draft links are valid", () => {
	const live = parseDerivedRequest(body, "submit");
	if (!live) throw new Error("Missing localized request");
	expect(
		resolveImage(
			{ ...live, version: 3, slots: draft.references, files: [], input: key },
			rows,
			contracts,
			derivedWording,
		),
	).toBeNull();
});

test("localized drafts separate the source, mask and optional ordered guides in the exact request", () => {
	expect(createDerivedDraft(row).options).toEqual(options);
	expect(resolveDerived({ key, draft }, rows, contracts)).toMatchObject({
		sources: { references: 1, masks: 1, guides: 0 },
	});
	expect(resolveDerived({ key, draft }, rows, contracts)?.request).toEqual(wire);
	const edited = {
		...draft,
		prompt: "  Paint the gate  ",
		guides: guides.map(link),
		options: { ...options, quality: "very_low", seed: 0, n: 8 },
	};
	const resolved = resolveDerived({ key, draft: edited }, rows, contracts);
	expect(resolved?.sources).toEqual({ references: 1, masks: 1, guides: 3 });
	expect(resolved?.request?.body).toEqual({
		model: key.model,
		input: { ...input, quality: "very_low", n: 8, seed: 0, reference_image_urls: guides },
	});
	for (const quality of ["low", "high"])
		expect(
			resolveDerived(
				{ key, draft: { ...draft, options: { ...options, quality, seed: 2147483647 } } },
				rows,
				contracts,
			),
		).not.toBeNull();
});

test("localized drafts refuse nonpublic links, staged files and mode changes", () => {
	const file = { kind: "file" };
	for (const invalid of [
		{ references: [file, link(mask)] },
		{ references: [link(source), file] },
		{ guides: [file] },
		{ guides: [link("https://MEDIA.example.org:443/mask.png")] },
		{ references: [link(source), link(source.replace("#view", "#mask"))] },
		{ guides: [link(slotPlaceholder(3))] },
		{ references: [link(source), link("http://127.0.0.1/a")] },
		{ guides: [...guides, "https://guide.example.org/d"].map(link) },
		{ prompt: "   " },
		{ prompt: "p".repeat(10001) },
		...[
			{ size: "512x512" },
			{ n: 9 },
			{ seed: -1 },
			{ quality: "ultra" },
			{ background: "opaque" },
			{ context_window: "none" },
			{ mask_url: mask },
		].map((change) => ({ options: { ...options, ...change } })),
	])
		expect(validateDerivedDraft(row, { ...draft, ...invalid }).ok).toBeFalse();
});

test("the localized wire accepts only the signed mode, explicit settings and exact public media layout", () => {
	expect(validDerivedBody(key, schemas, wire)).toBeTrue();
	for (const change of [
		{ mask_url: undefined },
		{ mask_url: [mask] },
		{ mask_url: slotPlaceholder(2) },
		{ mask_url: "http://localhost/mask" },
		{ image_urls: [source, mask] },
		{ image_urls: [mask] },
		{ image_urls: ["https://media.example.org./mask.png"] },
		{ mask_url: source.split("#")[0] },
		{ reference_image_urls: [] },
		{ reference_image_urls: ["https://MEDIA.example.org:443/mask.png"] },
		{ reference_image_urls: [...guides, "https://guide.example.org/d"] },
		{ reference_image_urls: ["data:image/png;base64,AAAA"] },
		{ context_window: "none" },
		{ edit_precision: "regular" },
		{ size: "16:9" },
		{ quality: "ultra" },
		{ n: 9 },
		{ n: 1.5 },
		{ seed: 2147483648 },
		{ seed: 0.1 },
		{ prompt: " padded " },
		{ prompt: " " },
		{ prompt: "p".repeat(10001) },
		{ enable_safety_checker: false },
		{ background: "opaque" },
		{ output_format: "png" },
		{ callback_url: mask },
	])
		expect(
			validDerivedBody(key, schemas, {
				...wire,
				body: { ...wire.body, input: { ...input, ...change } },
			} as typeof wire),
		).toBeFalse();
	expect(
		validDerivedBody(key, schemas, {
			...wire,
			body: { ...wire.body, callback_url: mask },
		} as typeof wire),
	).toBeFalse();
	for (const field of Object.keys(input)) {
		const incomplete = { ...input };
		Reflect.deleteProperty(incomplete, field);
		expect(
			validDerivedBody(key, schemas, { ...wire, body: { ...wire.body, input: incomplete } }),
		).toBeFalse();
	}
});

test("both pinned inputs have to match the reviewed schemas", () => {
	for (const side of ["catalog", "rest"] as const) {
		const pin = schemas[side];
		if (!pin) throw new Error("Missing schema");
		for (const change of [
			{ sha256: "0".repeat(64) },
			{ schema: { ...pin.schema, additionalProperties: true } },
		])
			expect(
				validDerivedBody(key, { ...schemas, [side]: { ...pin, ...change } }, wire),
			).toBeFalse();
	}
});

test("the localized row requires the reviewed manual at Review and at claim", () => {
	expect(recheckImageEvidence(key)).toBeTrue();
	expect(reviewManualProblem(key)).toBeNull();

	const invalidPins: Record<string, string>[] = [{}, { [key.model]: "0".repeat(64) }];
	for (const pins of invalidPins) {
		expect(reviewManualProblem(key, pins)).toBeTruthy();
		expect(resolveDerived({ key, draft }, rows, contracts, pins)).toBeNull();
	}
});

test("localized claims recheck evidence and approvals, then replay after restart and a manual change", async () => {
	const dir = await createOwnerDirectory();
	let db = await openInstallation(dir);
	try {
		const store = providerStore(db);
		await store.save("poyo", "offline-mask-fixture", 123, true, 0);
		const manualPins = { ...currentPins };
		let withdraw = false;
		const sent: unknown[] = [];
		const open = () =>
			createSubmissionQueue(
				db,
				providerStore(db).credential,
				async (_id, _provider, _key, request) => {
					sent.push(request);
				},
				async () => {
					if (withdraw) manualPins[key.model] = "changed";
					return {};
				},
				Date.now,
				undefined,
				undefined,
				{ rows, contracts, manualPins },
			);
		const api = await open();
		const live = parseDerivedRequest(
			{ ...body, draft: { ...draft, options: { ...options, n: 8 }, guides: guides.map(link) } },
			"submit",
		);
		if (!live) throw new Error("Missing localized request");
		const review = await api.review("owner", live);
		if (!("token" in review)) throw new Error("Missing Review");
		expect(review).toMatchObject({ requiresConsent: true, requiresAcknowledgement: true });
		const click = { ...live, acceptUnknown: true, acknowledgeD4: true, token: review.token };
		expect(await api.submit("owner", { ...click, acknowledgeD4: false })).toEqual({
			error: "invalid",
		});
		expect(await api.submit("owner", { ...click, acceptUnknown: false })).toEqual({
			error: "invalid",
		});
		expect(
			await api.submit("owner", {
				...click,
				draft: { ...live.draft, references: [link(mask), link(source)] },
			}),
		).toEqual({ error: "invalid" });
		withdraw = true;
		expect(await api.submit("owner", click)).toMatchObject({ error: "stale" });
		expect(await api.review("owner", live)).toEqual({ error: "invalid" });
		expect(sent).toEqual([]);

		withdraw = false;
		manualPins[key.model] = currentPins[key.model];
		const fresh = await api.review("owner", live);
		if (!("token" in fresh)) throw new Error("Missing fresh Review");
		const accepted = { ...click, token: fresh.token };
		const claim = await api.submit("owner", accepted);
		if (!("jobId" in claim)) throw new Error("Missing localized claim");
		expect(sent).toEqual([
			{
				...wire,
				body: { model: key.model, input: { ...input, reference_image_urls: guides, n: 8 } },
			},
		]);
		await db.close();
		db = await openInstallation(dir);
		manualPins[key.model] = "changed";
		const restarted = await open();
		expect(await restarted.submit("owner", accepted)).toEqual(claim);
		expect(sent).toHaveLength(1);
		const stored = await db.use((connection) =>
			connection.get<{ contract: string }>(
				sql`SELECT contract FROM image_job WHERE id=${claim.jobId}`,
			),
		);
		if (!stored) throw new Error("Missing stored localized contract");
		expect(JSON.parse(stored.contract)).toMatchObject({
			references: 5,
			sources: { references: 1, masks: 1, guides: 3 },
			save: { count: 8 },
		});
		for (const url of [source, mask, ...guides]) expect(stored.contract).not.toContain(url);
	} finally {
		await db.close();
		await rm(dir, { recursive: true, force: true });
	}
});

test("localized Review distinguishes the mask from the source and discloses whole-image fallback", () => {
	const guidance = reviewGuidance(row);
	expect(JSON.stringify(guidance.reference)).not.toMatch(/local |upload|JPEG|PNG/);
	const wording = derivedWording(row, options, 2);
	expect(wording.edit?.order).toContain("black");
	expect(wording.edit?.order).toContain("white");
	expect(wording.edit?.limit).toContain("whole image");
	expect(wording.edit?.limit).toContain("alpha");
	expect(wording.edit?.disclosure.join(" ")).toContain("full link");
	expect(wording.priceNotes?.join(" ")).toContain("4,194,304");
	expect(wording.samePath).toContain("2026-12-19");
	expect(wording.gallery).toContain("20 megapixels");
});

test("localized estimates require the exact link mode and paired rate in Review and Queue", () => {
	const feed = decodePoyoPricingFeed(g7c);
	const rateKey = row.rateKey;
	if (!feed || !rateKey) throw Error("Missing price inputs");
	const now = Date.parse(feed.confirmedAt) + 1000;
	const basis = {
		revision: feed.revision,
		feedSha256: "0".repeat(64),
		digests: { [rateKey]: row.basis },
	};
	const rates = {
		...feed.rates,
		[rateKey]: {
			kind: "per-request-table" as const,
			table: { "2K": { very_low: "2" }, "4K": { medium: "7" } },
		},
	};
	const feeds = { poyo: { ...feed, rates }, poyoBasis: basis };
	const quote = (change: Record<string, unknown>, from: PricingFeeds = feeds, at = now) => {
		const request = { ...input, ...change };
		const price = estimateDerivedPrice(from, row, request, at);
		expect(estimateCatalogPrice(from, row, request, at, imageCountFor(key))).toEqual(price);
		return price;
	};
	expect(quote({})).toMatchObject({ status: "maximum", perRequest: "7" });
	expect(quote({ prompt: "🌲".repeat(10000) })).toMatchObject({
		status: "maximum",
		perRequest: "7",
	});
	expect(quote({ n: 8, reference_image_urls: guides })).toMatchObject({
		status: "maximum",
		perRequest: "56",
	});
	expect(quote({ quality: "very_low" })).toMatchObject({ status: "known", perRequest: "2" });
	expect(quote({ quality: "very_low", n: 8 })).toMatchObject({
		status: "maximum",
		perRequest: "16",
	});
	expect(quote({}, { poyo: feed, poyoBasis: basis })).toMatchObject({ status: "unknown" });
	expect(quote({}, { ...feeds, poyoBasis: { ...basis, digests: {} } })).toMatchObject({
		status: "unknown",
	});
	expect(quote({}, feeds, now + pricingMaxAgeMs)).toMatchObject({ status: "unknown" });
	expect(estimateCatalogPrice(feeds, row, { ...input, n: 9 }, now, undefined).status).toBe(
		"unknown",
	);
	for (const bad of [
		{ seed: -1 },
		{ seed: 2147483648 },
		{ seed: 1.5 },
		{ seed: undefined },
		{ seed: "1" },
		{ quality: "MEDIUM" },
		{ n: 9 },
		{ prompt: "" },
		{ prompt: "🌲".repeat(10001) },
		{ mask_url: undefined },
		{ mask_url: source },
		{ context_window: "none" },
		{ edit_precision: "low" },
		{ size: "1:1" },
	])
		expect(quote(bad)).toMatchObject({ status: "unknown" });
});
