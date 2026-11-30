// The tier Poyo.ai bills a size at (catalog engine spec, "Pricing"). The estimator reads it as a
// table dimension and Review states it; this is the only evaluator of a `BilledTier` rule.

import { canonicalSize } from "./custom-size";
import type { QueueField } from "./queue-row";
import type { Tier } from "./schema";

const tiers: readonly Tier[] = ["1K", "2K", "4K"];

/**
 * A billed tier and the branch that gave it, a maximum (`auto` priced from a source Siluet cannot
 * read), or a disputed custom size with the tier its pixels give.
 */
export type BilledTierResult =
	| { readonly tier: Tier; readonly from: "preset" | "auto" | "only" | "custom" }
	| { readonly atMost: Tier }
	| { readonly disputed: Tier };

const isTier = (value: unknown): value is Tier => tiers.some((tier) => tier === value);

/**
 * The billed tier of a size field for a request body, or undefined where it has none: no rule, a
 * value that is neither listed nor a canonical custom size, or no valid resolution where the rule
 * reads one.
 */
export function billedTierOf(
	field: Pick<QueueField, "wire" | "values" | "billedTier">,
	input: Readonly<Record<string, unknown>>,
): BilledTierResult | undefined {
	const rule = field.billedTier;
	if (!rule) return;
	const size = input[field.wire];
	const resolution = isTier(input.resolution) ? input.resolution : undefined;
	const at = (tier: "resolution" | Tier) => (tier === "resolution" ? resolution : tier);
	if (size === "auto" && field.values?.includes(size)) {
		const { auto } = rule;
		if (typeof auto !== "object") {
			const tier = at(auto);
			return tier && { tier, from: "auto" };
		}
		const { only } = auto;
		return only && only.values.some((value) => value === input[only.field])
			? { tier: only.tier, from: "only" }
			: { atMost: auto.atMost };
	}
	const custom = canonicalSize(size);
	if (!custom) {
		if (!field.values?.some((value) => value === size)) return;
		const tier = at(rule.preset);
		return tier && { tier, from: "preset" };
	}
	const pixels = custom.width * custom.height;
	const byPixels = rule.custom.upTo.find(([bound]) => pixels <= bound)?.[1] ?? rule.custom.above;
	const reads = rule.custom.resolution === "higher" || rule.disputed;
	if (reads && !resolution) return;
	const tier =
		rule.custom.resolution === "higher" &&
		resolution &&
		tiers.indexOf(resolution) > tiers.indexOf(byPixels)
			? resolution
			: byPixels;
	const { disputed } = rule;
	if (disputed && resolution === disputed.resolution && pixels > disputed.pixelsAbove)
		return { disputed: tier };
	return { tier, from: "custom" };
}
