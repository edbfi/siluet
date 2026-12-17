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

const deliveryNotice =
	"Billed per actual output image; 1 image pre-authorized on submit, settled by actual output count if multiple images are generated (up to 30 images)";

/** Match the entire Standard grid by key and parameters, then select only Generate / Edit. */
export function ordinaryRows(
	rows: readonly unknown[],
	shown: readonly PriceRow[],
	resolutions: readonly string[],
	changed: (what: string) => Error,
) {
	const ordinary = new Map<string, Record<string, unknown>>();
	const excluded = new Set(
		resolutions.flatMap((resolution) => [
			`resolution=${resolution}|task=layer`,
			...(resolution === "1K" ? [] : [`resolution=${resolution}|task=upscale`]),
		]),
	);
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
		if ((row.is_default ?? false) !== (!hasTask && resolution === "1K"))
			throw changed("a conflicting default tier");
		if (hasTask) {
			if (task !== "upscale" && task !== "layer") throw changed("unknown task mode");
			const key = `${resolutionKey}|task=${task}`;
			if (row.key !== key && row.key !== `task=${task}|${resolutionKey}`)
				throw changed("the row key and task parameters disagree");
			if (!excluded.delete(key)) throw changed("an unexpected or repeated task tier");
			continue;
		}
		if (row.key !== resolutionKey) throw changed("the row key and task parameters disagree");
		const label = resolution + deliveryNotice;
		if (ordinary.has(label)) throw changed("an ordinary tier appears twice");
		ordinary.set(label, row);
	}
	if (excluded.size) throw changed("missing upscale or layer tiers");
	if (ordinary.size !== resolutions.length || shown.length !== resolutions.length)
		throw changed("missing ordinary tiers or a visible table for another mode");
	return shown.map(({ label, group }) => {
		const row = ordinary.get(label);
		if (group !== undefined || !row)
			throw changed("the visible tier or its delivery notice differs");
		ordinary.delete(label);
		return row;
	});
}

/**
 * Seedream 5.5 documents one ordinary result (generation reference, 2026-12-09).
 * Only Standard's reviewed reservation can quote a unit without fixing the result count.
 */
function matchesImageBilling(
	quote: Record<string, unknown>,
	params: Record<string, unknown>,
	standard: boolean,
): boolean {
	if (
		quote.charge_type !== "per_image" ||
		quote.price_basis !== "results" ||
		quote.unit !== "image" ||
		(standard
			? quote.max_results !== 30 || quote.estimated_price_type !== "maximum_reservation"
			: quote.max_results !== 1)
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
		(!standard || Object.keys(conditions).length === Object.keys(params).length) &&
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
				!matchesImageBilling(quote, params, ordinaryTask !== undefined)
	)
		throw changed("another charge type");
	const usd = decimal(quote.unit_price);
	if (!usd) throw changed("an unreadable rate");
	if (quote.estimated_price !== quote.unit_price)
		throw changed("an estimate differing from the rate");

	// The billed parameters: the spec's tier, its fixed values, and a reference count.
	const tier: Record<string, string> = {};
	if (spec.durationTier !== undefined && params.duration !== spec.durationTier)
		throw changed("missing or unexpected duration");
	const expected = new Set([...spec.tier, ...Object.keys(spec.fixed ?? {})]);
	const count = Object.hasOwn(params, "input_image_count");
	for (const [key, value] of Object.entries(params)) {
		if (key === "duration" && spec.durationTier !== undefined) continue;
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

	if (spec.durationTier !== undefined) {
		const parts = typeof row.key === "string" ? row.key.split("|") : [];
		if (
			count ||
			parts.length !== spec.tier.length + 1 ||
			!parts.includes(`duration=${spec.durationTier}`) ||
			spec.tier.some((key) => !parts.includes(`${key}=${tier[key]}`))
		)
			throw changed("the row key and five-second tier disagree");
	}

	return { quote, usd, tier, count };
}
