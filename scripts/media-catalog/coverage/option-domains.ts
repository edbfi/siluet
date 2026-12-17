import type { DerivedOption, Domain } from "../derive";
import type { Offered } from "../verified";

export const range = (domain: Domain) =>
	domain.values
		? domain.values.map((value) => JSON.stringify(value)).join(", ")
		: domain.maxLength !== undefined
			? `up to ${domain.maxLength} characters`
			: `${domain.minimum ?? "…"}–${domain.maximum ?? "…"}`;

/**
 * Why a verified composer does not offer the whole documented domain, or null when it does. A
 * boolean's domain is both values, though its schema lists none.
 */
export function offerGap(
	domain: Domain,
	offered: Offered | undefined,
	kind?: DerivedOption["kind"],
	/** A video frame field: offering one spelling offers its case-only alias (`1080P` is `1080p`). */
	aliases = false,
) {
	if (!offered) return "not offered by the composer";
	if (kind === "number" && !("decimal" in offered && offered.decimal))
		return "composer does not offer decimals";
	if (kind === "color" || "rgb" in offered)
		return kind === "color" && "rgb" in offered
			? null
			: "composer color control differs from the schema";
	if ("values" in offered) {
		const values = kind === "boolean" ? [false, true] : (domain.values ?? []);
		const lower = (value: unknown) => String(value).toLowerCase();
		const missing = values.filter(
			(value) =>
				!offered.values.includes(value) &&
				!(aliases && offered.values.some((other) => lower(other) === lower(value))),
		);
		return missing.length
			? `composer omits ${missing.map((v) => JSON.stringify(v)).join(", ")}`
			: null;
	}
	if ("maxCodePoints" in offered)
		return domain.maxLength !== undefined && offered.maxCodePoints < domain.maxLength
			? `composer allows ${offered.maxCodePoints} of ${domain.maxLength} characters`
			: null;
	if ("maxBytes" in offered)
		return domain.maxLength !== undefined && offered.maxBytes < 4 * domain.maxLength
			? `Siluet's ${offered.maxBytes}-byte envelope excludes the documented ${domain.maxLength} characters`
			: null;
	if (domain.values) {
		const missing = domain.values.filter(
			(value) => typeof value !== "number" || value < offered.minimum || value > offered.maximum,
		);
		return missing.length
			? `composer omits ${missing.map((value) => JSON.stringify(value)).join(", ")}`
			: null;
	}
	const below = domain.minimum !== undefined && offered.minimum > domain.minimum;
	const above = domain.maximum !== undefined && offered.maximum < domain.maximum;
	return below || above
		? `composer offers ${offered.minimum}–${offered.maximum} of ${domain.minimum}–${domain.maximum}`
		: (offered.combinationGap ?? null);
}

const wholeNumbers = new Set<DerivedOption["kind"]>(["count", "integer"]);

/**
 * Values that only one source accepts beyond the shared domain, each its own unknown item with
 * question 8: enum values and the tails of `minimum`, `maximum` and `maxLength`. A bound one
 * source omits leaves that source unbounded.
 */
export function disputedTails(option: DerivedOption): { values: string }[] {
	const { disputed, domain } = option;
	if (!disputed) return [];
	const tails: { values: string }[] = [];
	if (domain.values) {
		const values = [
			...new Set([...(disputed.catalog.values ?? []), ...(disputed.api.values ?? [])]),
		];
		const only = values.filter((value) => !domain.values?.includes(value));
		if (only.length) tails.push({ values: range({ values: only }) });
	}
	const sides = [disputed.catalog, disputed.api];
	const wider = (key: "minimum" | "maximum" | "maxLength", pick: (...n: number[]) => number) => {
		const bounds = sides.map((side) => side[key]);
		return bounds.some((bound) => bound === undefined) ? undefined : pick(...(bounds as number[]));
	};
	const whole = wholeNumbers.has(option.kind);
	if (domain.minimum !== undefined) {
		const low = wider("minimum", Math.min);
		if (low !== domain.minimum)
			tails.push({
				values: whole
					? `${low ?? "…"}–${domain.minimum - 1}`
					: `below ${domain.minimum}${low === undefined ? "" : ` down to ${low}`}`,
			});
	}
	if (domain.maximum !== undefined) {
		const high = wider("maximum", Math.max);
		if (high !== domain.maximum)
			tails.push({
				values: whole
					? `${domain.maximum + 1}–${high ?? "…"}`
					: `above ${domain.maximum}${high === undefined ? "" : ` up to ${high}`}`,
			});
	}
	if (domain.maxLength !== undefined) {
		const longest = wider("maxLength", Math.max);
		if (longest !== domain.maxLength)
			tails.push({ values: `${domain.maxLength + 1}–${longest ?? "…"} characters` });
	}
	return tails;
}
