import { isCreditRate } from "../../../../../src/lib/shared/pricing/decimal.ts";
import type { GuideSpec } from "../catalog.ts";
import type { PriceRow } from "./table.ts";

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A rate in the page data as a bounded positive decimal string. */
export function decimal(value: unknown): string | undefined {
	if (typeof value !== "number" || !Number.isFinite(value)) return;
	const text = String(value);
	return /^\d+(?:\.\d+)?$/.test(text) && isCreditRate(text) ? text : undefined;
}

/** The Standard guide embeds ordinary, upscale and layer rows under a single pricing card. */
export function ordinaryRows(
	rows: readonly unknown[],
	shown: readonly PriceRow[],
	resolutions: readonly string[],
	changed: (what: string) => Error,
) {
	const ordinary = new Map<string, Record<string, unknown>>();
	for (const row of rows) {
		if (!isRecord(row) || !isRecord(row.params)) throw changed("unreadable task parameters");
		const { resolution, task } = row.params;
		const hasTask = Object.hasOwn(row.params, "task");
		if (
			typeof resolution !== "string" ||
			!resolutions.includes(resolution) ||
			Object.keys(row.params).length !== (hasTask ? 2 : 1)
		)
			throw changed("unexpected task parameters");
		const resolutionKey = `resolution=${resolution}`;
		if (hasTask) {
			if (task !== "upscale" && task !== "layer") throw changed("unknown task mode");
			if (
				row.key !== `${resolutionKey}|task=${task}` &&
				row.key !== `task=${task}|${resolutionKey}`
			)
				throw changed("the row key and task parameters disagree");
			continue;
		}
		if (row.key !== resolutionKey) throw changed("the row key and task parameters disagree");
		if (ordinary.has(resolution)) throw changed("an ordinary tier appears twice");
		ordinary.set(resolution, row);
	}
	if (ordinary.size !== resolutions.length || shown.length !== resolutions.length)
		throw changed("missing ordinary tiers or a visible table for another mode");
	const seen = new Set<string>();
	return shown.map(({ label, group }) => {
		const tier = label.toUpperCase();
		const row = ordinary.get(tier);
		if (group || !row || seen.has(tier))
			throw changed("the visible table differs from the ordinary tiers");
		seen.add(tier);
		return row;
	});
}

/**
 * Whether a delivered-image rate covers the one-result request at the quoted rate.
 * The Seedream 5.5 API page says "Billing uses the per-delivered-image mode (`per_image`)",
 * "Each output image is billed by its resolution tier", and "Ordinary generation returns one
 * image" (2026-12-09).
 * With `requireFullTier`, Nano Banana 3 Standard requires the default result conditions
 * to match every quoted tier parameter.
 */
function chargesForOneImage(
	quote: Record<string, unknown>,
	params: Record<string, unknown>,
	requireFullTier = false,
): boolean {
	if (
		quote.charge_type !== "per_image" ||
		quote.price_basis !== "results" ||
		quote.unit !== "image" ||
		quote.max_results !== 1
	)
		return false;
	const results = quote.result_rates;
	if (!isRecord(results) || Object.keys(results).join() !== "default") return false;
	const result = results.default;
	if (!isRecord(result) || Object.keys(result).sort().join() !== "conditions,unit_price")
		return false;
	const { conditions } = result;
	return (
		result.unit_price === quote.unit_price &&
		isRecord(conditions) &&
		(!requireFullTier || Object.keys(conditions).length === Object.keys(params).length) &&
		Object.entries(conditions).every(
			([key, value]) => Object.hasOwn(params, key) && params[key] === value,
		)
	);
}

/** Validate the charge, price and tier parameters of a single quote. */
export function readQuote(row: unknown, spec: GuideSpec, changed: (what: string) => Error) {
	const { model, ordinaryTask } = spec;
	const tokens = spec.unit === "million-total-tokens";
	if (!isRecord(row) || !isRecord(row.quote)) throw changed("a row has no quote");
	const { quote } = row;
	if (quote.model !== model) throw changed("a row quotes another model");
	const params = row.params ?? {};
	if (!isRecord(params)) throw changed("unreadable parameters");
	// Standard requires per-image billing, even if a different charge type quotes the same amount.
	if (
		tokens
			? quote.charge_type !== "per_token" ||
				quote.price_basis !== "total_tokens" ||
				quote.unit !== "1m_tokens"
			: (ordinaryTask || quote.charge_type !== "per_request") &&
				!chargesForOneImage(quote, params, ordinaryTask !== undefined)
	)
		throw changed("another charge type");
	const usd = decimal(quote.unit_price);
	if (!usd) throw changed("an unreadable rate");
	// A quote whose estimate adds to its rate charges something this rate does not show.
	if (quote.estimated_price !== quote.unit_price) throw changed("an estimate above the rate");

	// The billed parameters: the spec's tier, its fixed values, and a reference count.
	const tier: Record<string, string> = {};
	const expected = new Set([...spec.tier, ...Object.keys(spec.fixed ?? {})]);
	const count = Object.hasOwn(params, "input_image_count");
	for (const [key, value] of Object.entries(params)) {
		const text =
			typeof value === "string" || typeof value === "boolean" ? String(value) : undefined;
		if (key === "input_image_count") {
			if (value !== 1) throw changed("unexpected parameters");
		} else if (!expected.has(key) || text === undefined) {
			throw changed("unexpected parameters");
		} else if (spec.fixed && Object.hasOwn(spec.fixed, key)) {
			if (spec.fixed[key] !== text) throw changed("unexpected parameters");
		} else tier[key] = text;
	}
	if (spec.tier.some((key) => !Object.hasOwn(tier, key))) throw changed("unexpected parameters");

	return { quote, usd, tier, count };
}
