import { undocumentedTiers } from "../../../src/lib/server/providers/poyo/catalog/image/tiers";
import { isFrameOperation } from "../../../src/lib/shared/media-catalog/frame-roles";
import { isKlingOmniReference } from "../../../src/lib/shared/media-catalog/toapis-kling-omni";
import { type Key, p3 } from "../assignment";
import {
	type DerivedOption,
	type DerivedRow,
	narrowedDomain,
	sizeScopedTiers,
	undocumentedTierValues,
} from "../derive";
import { happyWanOption } from "../providers/poyo/happywan-coverage";
import { fixedMaskSelector } from "../providers/poyo/references";
import {
	flashLevelDispute,
	geminiQualityCoverage,
	geminiSafetyGap,
	geminiThinkingGap,
	nanoContinuationCoverage,
} from "../providers/toapis/coverage";
import { toapisTextLimit } from "../providers/toapis/text-coverage";
import type { Offered } from "../verified";
import { type CoverageItem, frameBearing, noMaximumCount } from "./items";
import { keyReasons } from "./keys";
import { disputedTails, offerGap, range } from "./option-domains";

/**
 * One creator option's obligations on one key; fixed values add none. `covered` names the
 * key's covered path: its verified composer, or the contract-covered derived composer.
 */
export function optionObligations(
	key: Key & { verified: boolean },
	row: DerivedRow,
	option: DerivedOption,
	offered: Record<string, Offered> | undefined,
	slice: string,
	covered: "verified" | "contract-covered" | null = key.verified ? "verified" : null,
): CoverageItem[] {
	const base = { ...key, slice, option: option.field };
	if (key.provider === "poyo") {
		const held = happyWanOption(key, option, slice, covered);
		if (held) return held;
	}
	const documented = narrowedDomain(row, option, key.operation);
	// Values held back until a later slice are one item, in every key state, and leave
	// the domain the rest of the option is judged on (G10a D2).
	const { held } = option;
	const heldItems: CoverageItem[] = held
		? [
				{
					...base,
					slice: held.slice,
					values: range({ values: held.values }),
					state: "pending",
					reason: held.reason,
					...(held.envelope && { envelope: true as const }),
				},
			]
		: [];
	const domain = held
		? { ...documented, values: documented.values?.filter((value) => !held.values.includes(value)) }
		: documented;
	// A boolean narrowed to one documented value is sent fixed, and a fixed value is no choice. On
	// a video row's frame operation (G8) or reference mode (G8b), so is any listed domain
	// of one value.
	if (
		domain.values?.length === 1 &&
		(option.kind === "boolean" || fixedMaskSelector(key, option.field))
	)
		return heldItems;
	if (
		row.media === "video" &&
		(isFrameOperation(key.operation) || key.operation === "reference-to-video") &&
		domain.values?.length === 1
	)
		return heldItems;
	const disputed: CoverageItem[] = disputedTails(option).map(({ values }) => ({
		...base,
		values,
		state: "unknown",
		reason: "the catalog and the API schema disagree",
		question: 8,
	}));
	if (key.provider === "toapis") {
		const dispute = flashLevelDispute(key, option.field);
		if (dispute) disputed.push({ ...base, ...dispute });
	}
	// The key's own reasons: the row's, then its operation's output reason. An option on a key
	// held by an output question is pending with it, not unknown.
	const reasons = keyReasons(row, key.operation);
	const blocked = (values: string): CoverageItem | null =>
		option.gap
			? { ...base, values, ...option.gap }
			: reasons.length
				? { ...base, values, state: "pending", reason: reasons.join("; ") }
				: null;
	if (option.kind === "count") {
		// `n: 1` is pinned. Shared counts above one are Phase 3 multi-output; a count with no
		// documented maximum is unknown, and on an operation that can queue its tail is listed gap 3
		// once the family qualifies more than one output (otherwise B).
		// Values only one source documents are unknown. An option's gap or its row's pending reasons
		// come first.
		const numbers = domain.values?.filter((value): value is number => typeof value === "number");
		const max = numbers ? Math.max(1, ...numbers) : domain.maximum;
		if (max !== undefined && max <= 1) return disputed;
		const values = `2–${max ?? "…"}`;
		const first = blocked(values);
		if (first) return [first, ...disputed];
		// Images on a covered key covers the counts it offers from 2 (multi-output image sets spec,
		// S1; the Kling series starts there, S9).
		const images = covered ? offered?.[option.field] : undefined;
		const top =
			images && "maximum" in images && images.minimum <= 2 && max !== undefined
				? Math.min(images.maximum, max)
				: 1;
		if (covered && max !== undefined && top >= 2) {
			const pendingTail: CoverageItem[] =
				top < max
					? [
							{
								...base,
								values: `${top + 1}–${max}`,
								state: "pending",
								reason: p3("multi-output and image sets"),
							},
						]
					: [];
			return [
				{
					...base,
					values: `2–${top}`,
					state: covered,
					reason: top < max ? "offered by Images" : "offered in full",
				},
				...pendingTail,
				...disputed,
			];
		}
		return [
			max === undefined
				? {
						...base,
						values,
						state: "unknown",
						reason: covered
							? noMaximumCount
							: `no documented maximum; counts above 1 are ${p3("multi-output and image sets")}`,
						question: 11,
					}
				: { ...base, values, state: "pending", reason: p3("multi-output and image sets") },
			...disputed,
		];
	}
	const items = [...disputed, ...heldItems];
	const values = range(domain);
	if (key.provider === "toapis") {
		if (covered && !reasons.length) {
			const continuation = nanoContinuationCoverage(key, row, option);
			if (continuation)
				return [...items, { ...base, values: "completed parent task", ...continuation }];
		}
		const limit = toapisTextLimit(
			row,
			option,
			domain,
			covered ? offered?.[option.field] : undefined,
		);
		if (limit) return [...items, { ...base, values, state: "unknown", ...limit }];
	}
	const first = blocked(values);
	if (first) {
		items.push(first);
		return items;
	}
	if (key.provider === "toapis") {
		const quality = geminiQualityCoverage(option.field, covered ? offered : undefined);
		if (quality) return [...items, { ...base, ...quality }];
	}
	// An integer with no documented maximum is unknown, as a count without one is, even when the
	// composer offers it (question 11). Listed values bound it.
	if (option.kind === "integer" && domain.maximum === undefined && !domain.values) {
		// Omni documents the list without a maximum. Count the offered range and its unknown tail separately.
		const offer =
			isKlingOmniReference(key) &&
			option.field === "metadata.image_list" &&
			offered?.[option.field];
		if (covered && offer && "maximum" in offer && offer.minimum === 1) {
			items.push({ ...base, values: range(offer), state: covered, reason: "offered by Video" });
			items.push({
				...base,
				values: range({ minimum: offer.maximum + 1 }),
				state: "unknown",
				reason: "no documented maximum",
				question: 11,
			});
			return items;
		}
		items.push({
			...base,
			values,
			state: "unknown",
			reason: "no documented maximum",
			question: 11,
		});
		return items;
	}
	if (covered) {
		// A covered option leaves its tiers documented at one size, its offered tiers of
		// undocumented size and its custom branch to their own items.
		const choice = offered?.[option.field];
		const offers = (value: unknown) =>
			!!choice && "values" in choice && choice.values.includes(value as never);
		// A tier documented at one size is covered there; the other offered sizes are question 11.
		const sizes = offered?.size;
		// A tier counts as covered only where its documented size is itself offered.
		const scoped = sizeScopedTiers(row, option, key.operation).filter(
			(tier) =>
				offers(tier.value) &&
				!!sizes &&
				"values" in sizes &&
				sizes.values.includes(tier.size as never),
		);
		for (const tier of scoped) {
			const value = JSON.stringify(tier.value);
			const others =
				sizes && "values" in sizes ? sizes.values.filter((size) => size !== tier.size) : [];
			items.push({
				...base,
				values: `${value} with size ${JSON.stringify(tier.size)}`,
				state: covered,
				reason: "documented at this size",
			});
			if (others.length)
				items.push({
					...base,
					values: `${value} with size ${others.map((size) => JSON.stringify(size)).join(", ")}`,
					state: "unknown",
					reason: `${tier.value}: output size documented only at ${tier.size}; Review states Gallery's limit`,
					question: undocumentedTiers.question,
				});
		}
		const stated = undocumentedTierValues(row, option, domain, key.operation).filter(offers);
		if (stated.length)
			items.push({
				...base,
				values: range({ values: stated }),
				state: "unknown",
				reason: undocumentedTiers.reason,
				question: undocumentedTiers.question,
			});
		// A bounded offer covers its range alongside the presets. An unknown remainder stays held.
		const customOffered = !!choice && "values" in choice && choice.custom === true;
		if (option.custom && (!customOffered || option.custom.state === "unknown")) {
			const { state, reason, question, envelope: whole } = option.custom;
			items.push({
				...base,
				values:
					customOffered && option.custom.range
						? "custom sizes beyond Gallery limits"
						: "custom sizes",
				state,
				reason,
				...(question !== undefined && { question }),
				...(whole && { envelope: true as const }),
			});
		}
		// Names a page allows without listing them are their own item, whatever the composer offers.
		if (option.unlisted) {
			const { values: unlisted, ...state } = option.unlisted;
			items.push({ ...base, values: unlisted, ...state });
		}
		// A pair the sources dispute stays refused, and is unknown with question 8 and both quotes.
		for (const pair of option.disputedCombinations ?? [])
			items.push({
				...base,
				values: combinationLabel(pair),
				state: "unknown",
				reason: "Poyo.ai's sources disagree whether these values combine",
				question: pair.question,
				evidence: pair.quotes.join(" | "),
			});
		const split = [...scoped.map((tier) => tier.value), ...stated];
		const remaining = split.length
			? { ...domain, values: domain.values?.filter((value) => !split.includes(value)) }
			: domain;
		const listed = range(remaining);
		const gap =
			(key.provider === "toapis"
				? (geminiSafetyGap(option, offered) ?? geminiThinkingGap(option, choice))
				: undefined) ??
			offerGap(
				remaining,
				choice,
				option.kind,
				row.media === "video" && frameBearing.has(option.field),
			);
		items.push(
			gap
				? {
						...base,
						values: listed,
						state: "pending",
						reason: gap,
						...(choice && "maxBytes" in choice && { envelope: true as const }),
					}
				: { ...base, values: listed, state: covered, reason: "offered in full" },
		);
		return items;
	}
	items.push({ ...base, values, state: "pending", reason: slice });
	return items;
}

/** A combination as coverage names it: `size "auto" with resolution "2K", "4K"`. */
const combinationLabel = ({
	when,
	refuses,
}: NonNullable<DerivedOption["disputedCombinations"]>[number]) =>
	[
		Object.entries(when)
			.map(([field, value]) => `${field} ${JSON.stringify(value)}`)
			.join(", "),
		Object.entries(refuses)
			.map(
				([field, values]) => `${field} ${values.map((value) => JSON.stringify(value)).join(", ")}`,
			)
			.join("; "),
	].join(" with ");
