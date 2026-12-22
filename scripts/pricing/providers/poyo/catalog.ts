import { createHash } from "node:crypto";
import { videoQueueRows } from "../../../../src/lib/server/providers/poyo/video-queue.ts";
import { poyoLayerKey } from "../../../../src/lib/shared/gallery/positioned-layers.ts";
import { canonicalJson as catalogJson } from "../../../../src/lib/shared/media-catalog/canonical.ts";
import { poyoQueueRows as queueRows } from "../../../../src/lib/shared/media-catalog/image-queue.ts";
import type {
	QueueKey,
	QueueOperation,
} from "../../../../src/lib/shared/media-catalog/queue-row.ts";
import { isCreditRate } from "../../../../src/lib/shared/pricing/decimal.ts";
import { isPricingRecord } from "../../../../src/lib/shared/pricing/feed.ts";
import {
	type DerivedRate,
	type FixedRate,
	isFrameTableRate,
	type MaximumTableRate,
	type PerSecondRate,
	type PriceTable,
	poyoRateKey,
	poyoTierKey,
	type ReferenceRate,
	type ReferenceTableRate,
	type Unavailable,
} from "../../../../src/lib/shared/pricing/poyo-feed.ts";
import { type GuidePage, guideBinds } from "../../../media-catalog/providers/poyo/image-guides.ts";
import pageReviews from "../../../media-catalog/sources/page-reviews.json";
import { type FormPage, type PriceForm, price, priceFormFor, rateKeyFor } from "./forms.ts";
import h3Contract from "./h3-max-contract.json";
import { unpricedFor } from "./unpriced.ts";

const numberToken = Symbol("JSON number token");
const resolutions = ["1K", "1.5K", "2K"] as const;
const models = ["z-image", "seedream-5.5", "h3-max"] as const;
// Every H3 Max resolution Poyo.ai bills and Siluet offers. At a revision already published
// without 1080p, publish.sh keeps the published rate until the next revision.
const h3Resolutions = ["480p", "768p", "1080p"] as const;

type Model = (typeof models)[number];
type ShippedRates = {
	"z-image": FixedRate | Unavailable;
	"seedream-5.5": ReferenceRate | Unavailable;
	"h3-max": PerSecondRate | Unavailable;
};
/** A rate the collector emits for a derived operation, including G7c's maximum and reference tables. */
type CollectedRate = DerivedRate | MaximumTableRate | ReferenceTableRate;
type Rates = ShippedRates & Record<string, CollectedRate | ShippedRates[Model]>;
type ModelRate<T extends Model> = Exclude<ShippedRates[T], Unavailable>;
/** Reports a rate key the collector leaves unpriced, with the reason. */
export type ReportGap = (rateKey: string, reason: string) => void;
/** One queued operation the collector prices: its model and operation. */
export type DerivedOperation = { readonly model: string; readonly operation: QueueOperation };
/** The queued operations of some derived Queue rows, once each, in row order. */
function operationsOf(rows: readonly { readonly key: QueueKey }[]): DerivedOperation[] {
	const seen = new Set<string>();
	return rows.flatMap(({ key: { model, operation } }) => {
		const key = rateKeyFor(model, operation);
		if (seen.has(key)) return [];
		seen.add(key);
		return [{ model, operation }];
	});
}
/** Omni 1.1 reference requests with a clip have their own flat price. This key never queues. */
export const omniClipPriceKey = {
	provider: "poyo",
	model: "gemini-omni-1.1-flash",
	route: "POST /api/generate/submit",
	operation: "video-reference-to-video",
} as const;
/** Collect the generated Queue rows, M7's separate decomposition operation and Omni 1.1's clip price. */
export const derivedOperations: readonly DerivedOperation[] = operationsOf([
	...queueRows,
	...videoQueueRows,
	{ key: poyoLayerKey },
	{ key: omniClipPriceKey },
]);

function hasKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
	return (
		isPricingRecord(value) &&
		Object.keys(value).length === keys.length &&
		keys.every((key) => Object.hasOwn(value, key))
	);
}

function hasValues(value: unknown, expected: readonly string[]): boolean {
	return (
		Array.isArray(value) &&
		value.length === expected.length &&
		expected.every((member) => value.includes(member))
	);
}

class ModelDrift extends Error {}

function numberSource(value: unknown): unknown {
	if (typeof value === "object" && value !== null && numberToken in value) {
		return value[numberToken];
	}
}

function credits(value: unknown): string {
	const source = numberSource(value);
	if (!isCreditRate(source)) {
		throw new ModelDrift("The rate is outside the reviewed positive decimal format.");
	}
	return source.includes(".") ? source.replace(/0+$/, "").replace(/\.$/, "") : source;
}

// Reviewed inputs and billing at the pinned catalog revision:
// https://github.com/PoyoAPI/poyo-devtools/blob/ecfa1803c30eb12678cc86fac18a51e5ce5fd697/artifacts/capability-catalog.json
const modelFields = [
	"billing",
	"category",
	"description",
	"examples",
	"execution_mode",
	"input_schema",
	"model_id",
	"output_schema",
	"service_type",
	"status",
	"supported_protocols",
	"supports_callback",
	"supports_streaming",
	"tags",
	"title",
	"tool_name",
];

const inputDescriptions = {
	"z-image":
		"Input parameters for generation. `size` is required for text-to-image. When `image_urls` is present, the request is routed to image editing automatically and `size` becomes optional.",
	"seedream-5.5": "Generate one image. With image_urls, edit or combine the reference images.",
};

const referenceItem = { type: "string", format: "uri" };
const safetyChecker = { type: "boolean", default: true };
const commonRatios = ["1:1", "4:3", "3:4", "16:9", "9:16"];

const inputSchemas = {
	"z-image": {
		type: "object",
		required: ["prompt"],
		properties: {
			prompt: { type: "string", maxLength: 1000 },
			size: { type: "string", enum: commonRatios },
			image_urls: { type: "array", items: referenceItem, maxItems: 1 },
			enable_safety_checker: safetyChecker,
		},
	},
	"seedream-5.5": {
		type: "object",
		required: ["prompt"],
		additionalProperties: false,
		properties: {
			prompt: { type: "string", maxLength: 5000, minLength: 5 },
			size: { type: "string", enum: [...commonRatios, "3:2", "2:3", "21:9", "auto"] },
			image_urls: { type: "array", items: referenceItem, minItems: 1, maxItems: 10 },
			enable_safety_checker: safetyChecker,
			resolution: { type: "string", enum: resolutions, default: "2K" },
			background: { type: "string", enum: ["auto", "transparent", "opaque"], default: "auto" },
			output_format: { type: "string", enum: ["png", "jpeg"], default: "png" },
		},
	},
};

type SchemaValue =
	| string
	| number
	| boolean
	| null
	| readonly SchemaValue[]
	| { readonly [key: string]: SchemaValue | undefined };

function matchesInputSchema(value: unknown, expected: SchemaValue, propertyNames = false): boolean {
	if (typeof expected === "number") return numberSource(value) === String(expected);
	if (Array.isArray(expected)) {
		// String lists are unordered sets. Schema lists such as allOf keep their order.
		if (expected.every((item) => typeof item === "string")) return hasValues(value, expected);
		return (
			Array.isArray(value) &&
			value.length === expected.length &&
			expected.every((item, index) => matchesInputSchema(value[index], item))
		);
	}
	if (expected === null || typeof expected !== "object") return value === expected;
	if (!isPricingRecord(value)) return false;

	// Annotations can change without affecting the request constraints. The
	// top-level operation description is checked separately.
	const keywords = Object.keys(value).filter(
		(key) => propertyNames || (key !== "description" && key !== "example" && key !== "examples"),
	);
	const expectedEntries = Object.entries(expected);
	return (
		keywords.length === expectedEntries.length &&
		expectedEntries.every(
			([key, schema]) =>
				Object.hasOwn(value, key) &&
				schema !== undefined &&
				matchesInputSchema(value[key], schema, !propertyNames && key === "properties"),
		)
	);
}

function reviewedInputs(row: Record<string, unknown>, model: Model) {
	if (
		!Object.keys(row).every((key) => modelFields.includes(key)) ||
		row.category !== { "z-image": "text2img", "seedream-5.5": "image", "h3-max": "video" }[model] ||
		row.service_type !== "generate" ||
		row.status !== "stable" ||
		row.execution_mode !== "async"
	) {
		throw new ModelDrift("The catalog model fields, route, or availability changed.");
	}
	const schema = row.input_schema;
	if (model === "h3-max") {
		if (!matchesInputSchema(schema, h3Contract.input_schema))
			throw new ModelDrift("The H3 Max request options changed.");
		return;
	}
	if (
		!isPricingRecord(schema) ||
		schema.description !== inputDescriptions[model] ||
		!matchesInputSchema(schema, inputSchemas[model])
	) {
		throw new ModelDrift("The catalog request options or reference limits changed.");
	}
}

function zImageRate(row: Record<string, unknown>): ModelRate<"z-image"> {
	const billing = row.billing;
	if (
		!hasKeys(billing, ["type", "unit", "credits", "input_credits", "output_credits"]) ||
		billing.type !== "fixed" ||
		billing.unit !== "request" ||
		billing.input_credits !== null ||
		billing.output_credits !== null
	) {
		throw new ModelDrift("The catalog Z-Image per-request billing rule changed.");
	}
	return { kind: "per-request", credits: credits(billing.credits) };
}

function seedreamRate(row: Record<string, unknown>): ModelRate<"seedream-5.5"> {
	const billing = row.billing;
	if (
		!hasKeys(billing, [
			"type",
			"unit",
			"credits",
			"input_credits",
			"output_credits",
			"formula",
			"parameters",
			"resolution_credits",
			"input_image_credits",
		]) ||
		billing.type !== "parameterized" ||
		billing.unit !== "image" ||
		billing.credits !== null ||
		billing.input_credits !== null ||
		billing.output_credits !== null ||
		billing.formula !==
			"resolution_credits[resolution] + reference_image_count * input_image_credits" ||
		!hasKeys(billing.parameters, ["resolution", "reference_image_count"]) ||
		billing.parameters.resolution !== "1K, 1.5K or 2K (defaults to 2K)" ||
		billing.parameters.reference_image_count !== "number of image_urls (0 for text-to-image)" ||
		!hasKeys(billing.resolution_credits, resolutions)
	) {
		throw new ModelDrift("The catalog Seedream per-image or reference billing rule changed.");
	}
	return {
		kind: "per-image-with-references",
		resolutions: {
			"1K": credits(billing.resolution_credits["1K"]),
			"1.5K": credits(billing.resolution_credits["1.5K"]),
			"2K": credits(billing.resolution_credits["2K"]),
		},
		perReference: credits(billing.input_image_credits),
	};
}

// Reviewed text-mode rule at the pinned revision: duration × per-second rate, with zero
// reference tokens outside reference mode.
function h3MaxRate(row: Record<string, unknown>): ModelRate<"h3-max"> {
	const billing = row.billing;
	if (!isPricingRecord(billing)) throw new ModelDrift("The catalog H3 Max billing is missing.");
	const { resolution_credits_per_second: rates, ...rule } = billing;
	if (!matchesInputSchema(rule, h3Contract.billingRule) || !hasKeys(rates, h3Resolutions))
		throw new ModelDrift("The catalog H3 Max per-second billing rule changed.");
	const resolutions: Record<string, string> = {};
	for (const resolution of h3Resolutions) resolutions[resolution] = credits(rates[resolution]);
	return { kind: "per-second-by-resolution", resolutions };
}

export function catalogRows(text: string): Map<string, Record<string, unknown>> {
	let catalog: unknown;
	try {
		// Preserve the source token so JSON.parse cannot silently round a rate.
		// https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/JSON/parse
		catalog = JSON.parse(text, (_key, value: unknown, context?: { source?: string }) =>
			typeof value === "number" ? { [numberToken]: context?.source } : value,
		);
	} catch {
		throw new Error("PoYo catalog contains invalid JSON.");
	}

	// The pinned artifact has 275 unique model IDs. A drop below 200 needs review
	// even if the new file still claims to contain a complete, unpaginated catalog.
	if (
		!hasKeys(catalog, ["schema_version", "has_more", "next_cursor", "items"]) ||
		typeof catalog.schema_version !== "string" ||
		!/^v1-[a-f0-9]{12}$/.test(catalog.schema_version) ||
		catalog.has_more !== false ||
		catalog.next_cursor !== null ||
		!Array.isArray(catalog.items) ||
		catalog.items.length < 200
	) {
		throw new Error("PoYo catalog is incomplete or its envelope changed.");
	}
	const rows = new Map<string, Record<string, unknown>>();
	for (const item of catalog.items) {
		if (
			!isPricingRecord(item) ||
			typeof item.model_id !== "string" ||
			!/^[a-z0-9][a-z0-9._:/-]{0,127}$/i.test(item.model_id) ||
			rows.has(item.model_id)
		) {
			throw new Error("PoYo catalog contains an invalid or duplicate model ID.");
		}
		// Every row in the pinned artifact has these three nonempty objects.
		// Validate their presence here and review known models' semantics separately.
		for (const section of [item.input_schema, item.output_schema, item.billing]) {
			if (!isPricingRecord(section) || Object.keys(section).length === 0) {
				throw new Error("PoYo catalog contains an incomplete model row.");
			}
		}
		rows.set(item.model_id, item);
	}
	return rows;
}

const noCredits = { credits: null, input_credits: null, output_credits: null };
const unfit = "Its billing does not fit a rate kind Siluet quotes.";
// The billing formulas of a tier per resolution, by the unit each charges. Siluet pins `n` to 1.
const tierFormulas = {
	request: ["resolution_credits[resolution]", "per-request-by-resolution"],
	image: ["n * resolution_credits[resolution]", "per-image-by-resolution"],
} as const;

/** The billing fields beyond `type` and `unit`: each listed one is present, the rest absent. */
function billingFields(
	billing: Record<string, unknown>,
	required: readonly string[],
	optional: Readonly<Record<string, unknown>>,
) {
	const allowed = ["type", "unit", ...required, ...Object.keys(optional)];
	return (
		required.every((key) => Object.hasOwn(billing, key)) &&
		Object.keys(billing).every((key) => allowed.includes(key)) &&
		Object.entries(optional).every(
			([key, value]) => !Object.hasOwn(billing, key) || billing[key] === value,
		)
	);
}

/** Credits per resolution tier, keyed as the feed and the lookup normalise them. */
function tierCredits(value: unknown): Record<string, string> {
	if (!isPricingRecord(value) || Object.keys(value).length === 0) throw new ModelDrift(unfit);
	const tiers: Record<string, string> = Object.create(null);
	const seen = new Set<string>();
	for (const [tier, amount] of Object.entries(value)) {
		const key = poyoTierKey(tier);
		if (!poyoRateKey.test(key)) throw new ModelDrift("Its resolution tiers have unusable names.");
		if (seen.has(key.toLowerCase()))
			throw new ModelDrift("Two of its resolution tiers normalise to the same key.");
		seen.add(key.toLowerCase());
		tiers[key] = credits(amount);
	}
	return tiers;
}

type RuleValue = PriceForm["rule"][string];

/** Whether a billing value is what the form reviewed: a price any positive credit value. */
function reviewed(value: unknown, expected: RuleValue | undefined): boolean {
	if (expected === price) return isCreditRate(numberSource(value));
	if (typeof expected === "number") return numberSource(value) === String(expected);
	if (expected === undefined || expected === null || typeof expected === "string")
		return value === expected;
	return (
		hasKeys(value, Object.keys(expected)) &&
		Object.entries(expected).every(([key, field]) => reviewed(value[key], field))
	);
}

// Three levels keep the table's deepest record at the fourth, as every older reader decodes it.
const maxTableLevels = 3;
/** A reviewed page; one watched by its quoted sections has no digest, so no form rests on it. */
type PageReview = GuidePage & { readonly sha256?: string; readonly accessed?: string };

/**
 * The billing table a form projects: every cell of its operation, keyed as the lookup reads. A
 * level with `keysBy` requires the exact keys its parent key names, so a ragged table gaps when a
 * cell appears or disappears.
 */
function projectTable(
	node: unknown,
	steps: PriceForm["prices"]["steps"],
	parent?: string,
): string | PriceTable {
	const [step, ...rest] = steps;
	if (!step) return credits(node);
	if (!isPricingRecord(node)) throw new ModelDrift("Its price table has another shape.");
	const keys = Object.keys(node);
	const named =
		"keysBy" in step && step.keysBy
			? parent !== undefined && Object.hasOwn(step.keysBy, parent)
				? step.keysBy[parent]
				: []
			: step.keys;
	if (named.some((key) => !keys.includes(key)))
		throw new ModelDrift("Its billing lacks a tier the reviewed form names.");
	if (keys.some((key) => !named.includes(key)))
		throw new ModelDrift("Its billing has a tier the reviewed form does not name.");
	if ("fixed" in step) return projectTable(node[step.fixed], rest, step.fixed);
	const table: Record<string, string | PriceTable> = Object.create(null);
	const seen = new Set<string>();
	const cells =
		"map" in step && step.map ? Object.entries(step.map) : named.map((key) => [key, key]);
	for (const [value, key] of cells) {
		const name = poyoTierKey(value);
		if (!poyoRateKey.test(name)) throw new ModelDrift("Its tiers have unusable names.");
		if (seen.has(name.toLowerCase()))
			throw new ModelDrift("Two of its tiers normalise to the same key.");
		seen.add(name.toLowerCase());
		table[name] = projectTable(node[key], rest, key);
	}
	return table;
}

/**
 * A derived row's rate from its reviewed form, or the first way its billing drifted from the
 * form: type and unit, formula, parameter texts, field set, values, page, then each table level.
 */
export function formRate(
	row: { readonly billing?: unknown },
	form: PriceForm,
	reviews: readonly PageReview[] = pageReviews.pages,
): CollectedRate {
	const billing = row.billing;
	if (!isPricingRecord(billing)) throw new ModelDrift(unfit);
	const { [form.prices.field]: prices, ...rest } = billing;
	const { rule } = form;
	if (rest.type !== rule.type || rest.unit !== rule.unit)
		throw new ModelDrift("Its billing type or unit changed.");
	if (rest.formula !== rule.formula) throw new ModelDrift("Its billing formula changed.");
	// The parameter text a value map rests on, such as omni-flash's `resolution_group`.
	if (form.quote) {
		const quote = form.quote;
		const [sent, read] = [rest.parameters, rule.parameters].map((texts) =>
			isPricingRecord(texts) ? texts[quote] : undefined,
		);
		if (read === undefined || sent !== read)
			throw new ModelDrift("The parameter text its value map rests on changed.");
	}
	// The parameter text a billed-tier rule rests on, such as MiniMax's `billing_tier`.
	if (form.tier) {
		const { parameter } = form.tier;
		const [sent, read] = [rest.parameters, rule.parameters].map((texts) =>
			isPricingRecord(texts) ? texts[parameter] : undefined,
		);
		if (read === undefined || sent !== read)
			throw new ModelDrift("The parameter text its billed tier rests on changed.");
	}
	if (!reviewed(rest.parameters, rule.parameters))
		throw new ModelDrift("Its billing parameter text changed.");
	if (prices === undefined || Object.keys(rest).some((key) => !Object.hasOwn(rule, key)))
		throw new ModelDrift("Its billing has a field the reviewed form does not name.");
	if (Object.keys(rule).some((key) => !Object.hasOwn(rest, key)))
		throw new ModelDrift("Its billing lacks a field the reviewed form names.");
	if (!Object.entries(rule).every(([key, value]) => reviewed(rest[key], value)))
		throw new ModelDrift("A reviewed billing value changed.");
	if (form.pricingFaqs?.some((pin) => !guideBinds(reviews, pin)))
		throw new ModelDrift("The reviewed pricing FAQ changed.");
	if (form.page && !pageReviewed(form.page, reviews))
		throw new ModelDrift("The reviewed page its mapping rests on changed.");
	if (form.prices.steps.filter((step) => !("fixed" in step)).length > maxTableLevels)
		throw new ModelDrift(
			"Its price table would need more than three levels, which older builds reject.",
		);
	const projected = projectTable(prices, form.prices.steps);
	if (form.prices.expected !== undefined && !reviewed(prices, form.prices.expected))
		throw new ModelDrift("A reviewed billing value changed.");
	if (form.kind === "per-request" || form.kind === "per-second") {
		if (typeof projected !== "string") throw new ModelDrift(unfit);
		return { kind: form.kind, credits: projected };
	}
	if (typeof projected === "string") throw new ModelDrift(unfit);
	if (form.kind === "per-image-by-resolution") {
		if (Object.values(projected).some((cell) => typeof cell !== "string"))
			throw new ModelDrift(unfit);
		const resolutions = projected as Record<string, string>;
		return {
			kind: form.kind,
			resolutions:
				form.operation === "sequential-image-set" ? { "2K": resolutions["2K"] } : resolutions,
		};
	}
	if (form.kind === "per-second-frame-table") {
		const frame = {
			kind: form.kind,
			table: projected,
			perImage: credits(billing.input_image_credits),
		};
		if (!isFrameTableRate(frame)) throw new ModelDrift(unfit);
		return frame;
	}
	if (form.kind === "per-request-reference-table") {
		if (!form.references) throw new ModelDrift(unfit);
		return {
			kind: form.kind,
			table: projected,
			perReference: credits(billing[form.references.credits]),
		};
	}
	return { kind: form.kind, table: projected };
}

/** Whether `page-reviews.json` still records the page as the form read it. */
function pageReviewed(page: FormPage, reviews: readonly PageReview[]) {
	const review = reviews.find(({ url }) => url === page.url);
	return review?.sha256 === page.sha256 && review.accessed === page.accessed;
}

/**
 * The rate of a billing block that fits a shipped kind exactly (a fixed charge per request, or a
 * tier per resolution charged per request or per image), or undefined when its shape fits none.
 */
function shippedRate(billing: Record<string, unknown>): DerivedRate | undefined {
	if (billing.type === "fixed" && billing.unit === "request") {
		if (!billingFields(billing, ["credits"], { input_credits: null, output_credits: null })) return;
		return { kind: "per-request", credits: credits(billing.credits) };
	}
	const tier =
		billing.type === "tiered" && (billing.unit === "request" || billing.unit === "image")
			? tierFormulas[billing.unit]
			: undefined;
	if (
		!tier ||
		billing.formula !== tier[0] ||
		!billingFields(billing, ["formula", "resolution_credits"], {
			...noCredits,
			parameters: billing.parameters,
		}) ||
		(billing.parameters !== undefined &&
			(!isPricingRecord(billing.parameters) ||
				!Object.values(billing.parameters).every((text) => typeof text === "string")))
	)
		return;
	return { kind: tier[1], resolutions: tierCredits(billing.resolution_credits) };
}

/**
 * A queued operation's rate: from its operation's reviewed form, or where its billing fits a
 * shipped kind exactly. Otherwise a named disposition, and then everything else, is a gap with its
 * reason. No named operation fits a shipped kind: each bills as `dynamic`, `token` or a
 * `parameterized` table.
 */
function derivedRate(row: Record<string, unknown>, operation: QueueOperation): CollectedRate {
	const model = String(row.model_id);
	const form = priceFormFor(model, operation);
	if (form) return formRate(row, form);
	const billing = row.billing;
	if (!isPricingRecord(billing)) throw new ModelDrift(unfit);
	const shipped = shippedRate(billing);
	if (shipped) return shipped;
	const disposition = unpricedFor(model, operation);
	if (disposition) throw new ModelDrift(`${disposition.slice}: ${disposition.reason}`);
	const formula = typeof billing.formula === "string" ? billing.formula : "";
	if (billing.type === "dynamic")
		throw new ModelDrift("Its price depends on usage that Siluet does not evaluate.");
	if (/reference_image_count|input_image/.test(formula))
		throw new ModelDrift("Its price depends on reference images, which Siluet does not evaluate.");
	throw new ModelDrift(unfit);
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** The SHA-256 of an entry's canonical billing and input schema, as `catalog:derive` binds it. */
function entryDigest(row: Record<string, unknown>) {
	return sha256(catalogJson({ billing: row.billing, input_schema: row.input_schema }));
}

/** Plain catalog rows, numbers included, keyed by model ID, for the basis digests. */
function plainRows(text: string): Map<string, Record<string, unknown>> {
	const { items } = JSON.parse(text) as { items: Record<string, unknown>[] };
	return new Map(items.map((item) => [item.model_id as string, item]));
}

export function normalizeRates(
	text: string,
	reportGap?: ReportGap,
	operations: readonly DerivedOperation[] = derivedOperations,
): { rates: Rates; digests: Record<string, string> } {
	const rows = catalogRows(text);
	function rateFor<Rate>(
		model: string,
		extract: (row: Record<string, unknown>) => Rate,
		review?: (row: Record<string, unknown>) => void,
		key = model,
	): Rate | { kind: "unavailable" } {
		try {
			const row = rows.get(model);
			if (!row) throw new ModelDrift("The model is missing from the complete catalog.");
			review?.(row);
			return extract(row);
		} catch (error) {
			if (!(error instanceof ModelDrift)) throw error;
			reportGap?.(key, error.message);
			return { kind: "unavailable" };
		}
	}
	const rates: Rates = {
		"z-image": rateFor("z-image", zImageRate, (row) => reviewedInputs(row, "z-image")),
		"seedream-5.5": rateFor("seedream-5.5", seedreamRate, (row) =>
			reviewedInputs(row, "seedream-5.5"),
		),
		"h3-max": rateFor("h3-max", h3MaxRate, (row) => reviewedInputs(row, "h3-max")),
	};
	// A derived rate applies to its row only while this digest equals the row's own basis.
	const plain = plainRows(text);
	const digests: Record<string, string> = {};
	for (const { model, operation } of operations) {
		const key = rateKeyFor(model, operation);
		if (Object.hasOwn(rates, key)) continue;
		const rate = rateFor(model, (row) => derivedRate(row, operation), undefined, key);
		if (rate.kind === "unavailable") continue;
		const digest = entryDigest(plain.get(model) as Record<string, unknown>);
		const reviewed = priceFormFor(model, operation)?.basis;
		if (
			(reviewed !== undefined ||
				rate.kind === "per-second" ||
				rate.kind === "per-second-frame-table") &&
			reviewed !== digest
		) {
			reportGap?.(key, "Its reviewed billing or input schema changed.");
			continue;
		}
		rates[key] = rate;
		digests[key] = digest;
	}
	return { rates, digests };
}
