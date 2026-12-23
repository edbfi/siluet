// The documented and offered domains of one derived option on one operation, after the reviewed
// value overrides. Coverage, the queue rows and the verified options share it. It reads no
// derived rows and imports no deriver at runtime.

import {
	type DocumentedTier,
	documentedTiers,
	undocumentedTiers,
} from "../../src/lib/server/providers/poyo/catalog/image/tiers";
import {
	type ReviewedFieldExclusion,
	type ReviewedOverride,
	reviewedFieldExclusions,
	reviewedOverrides,
} from "../../src/lib/server/providers/poyo/catalog/overrides";
import { ideogramMaskEvidence } from "../../src/lib/server/providers/poyo/catalog/references";
import { reviewedRules } from "../../src/lib/server/providers/poyo/catalog/rules";
import {
	kling25Default,
	kling25Input,
	kling25Text,
} from "../../src/lib/server/providers/poyo/catalog/video/kling25";
import type { VerifiedTiers } from "../../src/lib/shared/media-catalog/largest-output";
import { happyWanInputs, isPoyoHappyWan } from "../../src/lib/shared/media-catalog/poyo-happywan";
import { bindsTarget, type ReviewedRule } from "../../src/lib/shared/media-catalog/schema";
import type { DerivedOption, DerivedRow, Domain } from "./derive";
import pageReviews from "./sources/page-reviews.json";

const pageDigests = new Map(pageReviews.pages.map((page) => [page.url, page.sha256]));

export function operationOptions(row: DerivedRow, operation: string) {
	if (
		row.model === kling25Text.model &&
		operation === kling25Text.operation &&
		row.route === kling25Text.route &&
		row.catalog === kling25Input &&
		row.rest === kling25Input &&
		!row.pending.length &&
		!row.operationPending?.[operation]
	)
		return row.options.map((option): DerivedOption => {
			if (option.field !== "aspect_ratio") return option;
			const { gap: _gap, ...ratio } = option;
			return {
				...ratio,
				kind: "rule",
				domain: narrowedDomain(row, option, operation),
				preselect: kling25Default,
			};
		});
	// The mask forces automatic sizing. Listed sizes narrow through the value overrides.
	if (
		operation === ideogramMaskEvidence.operation &&
		row.model === ideogramMaskEvidence.model &&
		row.route === ideogramMaskEvidence.route &&
		row.catalog === ideogramMaskEvidence.inputs.catalog &&
		row.rest === ideogramMaskEvidence.inputs.rest
	)
		return row.options.map((option) => {
			if (option.field !== "size") return option;
			const { custom: _custom, ...automatic } = option;
			return automatic;
		});
	// HappyWan narrows duration only for generation. Keep the union on held operations.
	if (
		!isPoyoHappyWan({ provider: "poyo", model: row.model, route: row.route, operation }) ||
		row.catalog !== happyWanInputs.catalog ||
		row.rest !== happyWanInputs.rest
	)
		return row.options;
	return row.options.map(
		(option): DerivedOption =>
			option.field === "duration" && option.kind === "rule"
				? {
						...option,
						kind: "integer",
						domain: narrowedDomain(row, { ...option, kind: "integer" }, operation),
					}
				: option,
	);
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/**
 * The documented domain of one option on one operation: a boolean's two values, the listed values
 * and bounds of each construct-less rule bound to the row's catalog or REST schema, its model and
 * the operation on that field, then the reviewed value overrides (a page-sourced one only at its
 * page's pinned digest).
 */
export function narrowedDomain(
	row: Pick<DerivedRow, "model" | "catalog" | "rest">,
	option: DerivedOption,
	operation: string,
	overrides: readonly ReviewedOverride[] = reviewedOverrides,
	rules: readonly ReviewedRule[] = reviewedRules,
): Domain {
	let domain: Domain =
		option.kind === "boolean" ? { ...option.domain, values: [false, true] } : option.domain;
	// A rule kind already projects its rules' values; any other kind takes them here.
	const bound =
		option.kind === "rule"
			? []
			: rules.filter(
					(rule) =>
						rule.field === option.field &&
						rule.schemaSha256 === (rule.source === "catalog" ? row.catalog : row.rest) &&
						bindsTarget(rule, { model: row.model, operation }),
				);
	const listed = bound.filter((rule) => rule.values);
	if (listed.length) {
		const start = domain.values ?? (listed[0].values as Json[]);
		domain = {
			...domain,
			values: start.filter((value) =>
				listed.every((rule) => rule.values?.includes(value as string | number)),
			),
		};
	}
	for (const rule of bound) {
		if (rule.minimum !== undefined)
			domain = { ...domain, minimum: Math.max(rule.minimum, domain.minimum ?? rule.minimum) };
		if (rule.maximum !== undefined)
			domain = { ...domain, maximum: Math.min(rule.maximum, domain.maximum ?? rule.maximum) };
		if (rule.maxLength !== undefined)
			domain = {
				...domain,
				maxLength: Math.min(rule.maxLength, domain.maxLength ?? rule.maxLength),
			};
	}
	const excludes = overrides
		.filter(
			(override) =>
				override.model === row.model &&
				override.operation === operation &&
				override.field === option.field &&
				override.schemaSha256 === row.catalog &&
				(!override.page || pageDigests.get(override.page.url) === override.page.sha256),
		)
		.flatMap(({ excludes }) => excludes);
	if (!excludes.length || !domain.values) return domain;
	return { ...domain, values: domain.values.filter((value) => !excludes.includes(value)) };
}

/**
 * The fields a reviewed exclusion removes from one operation of a row, bound to its catalog hash.
 * An exclusion that covers every operation already left the row; one that covers only some stays
 * in `row.options` or `row.inputs`, and coverage, the queue rows and the cross-check filter it.
 */
export function excludedOn(
	row: Pick<DerivedRow, "model" | "catalog"> & Partial<Pick<DerivedRow, "rest">>,
	operation: string,
	exclusions: readonly ReviewedFieldExclusion[] = reviewedFieldExclusions,
) {
	return new Set(
		exclusions
			.filter(
				(exclusion) =>
					exclusion.model === row.model &&
					exclusion.operation === operation &&
					exclusion.schemaSha256 === row.catalog &&
					(!exclusion.paired || exclusion.schemaSha256 === row.rest),
			)
			.map(({ field }) => field),
	);
}

/**
 * Tiers of one option whose output size no source documents: the composer offers them, and Review
 * states Gallery's limit. A tier documented on this row's schema is not among them.
 */
export function undocumentedTierValues(
	row: Pick<DerivedRow, "model" | "catalog" | "media">,
	option: DerivedOption,
	domain: Domain,
	operation: string,
) {
	// A ToAPIs `metadata.resolution` is a resolution tier, and its tiers match in any case (G10a D2).
	const field = option.field.replace(/^metadata\./, "");
	if (row.media !== "image" || !(undocumentedTiers.fields as readonly string[]).includes(field))
		return [];
	const documented = (value: Json) =>
		option.documentedTiers?.includes(value) ||
		documentedTiers.some(
			(tier) =>
				tier.model === row.model &&
				tier.operation === operation &&
				tier.field === option.field &&
				tier.value === value &&
				tier.schemaSha256 === row.catalog,
		);
	const tier = (value: Json) =>
		typeof value === "string" &&
		(undocumentedTiers.values as readonly string[]).some(
			(listed) => listed.toLowerCase() === value.toLowerCase(),
		);
	return (domain.values ?? []).filter((value) => tier(value) && !documented(value));
}

/**
 * Tiers of one option that the provider documents at one size only, on this row's schema: covered
 * at that size, and offered with Review's statement at every other.
 */
export function sizeScopedTiers(
	row: Pick<DerivedRow, "model" | "catalog">,
	option: DerivedOption,
	operation: string,
): (DocumentedTier & { size: string })[] {
	return documentedTiers.filter(
		(tier): tier is DocumentedTier & { size: string } =>
			tier.size !== undefined &&
			tier.model === row.model &&
			tier.operation === operation &&
			tier.field === option.field &&
			tier.schemaSha256 === row.catalog,
	);
}

/**
 * What the composer may offer on one operation: the narrowed domain, less the values held back
 * until a later slice. Those are listed tiers no Gallery profile can save, whether the size is
 * unstated or over the limit (G13d), such as Nano Banana 3's 8K.
 */
export function offeredDomain(
	row: Pick<DerivedRow, "model" | "catalog" | "rest" | "media">,
	option: DerivedOption,
	operation: string,
): Domain {
	const domain = narrowedDomain(row, option, operation);
	const { held } = option;
	return held && domain.values
		? { ...domain, values: domain.values.filter((value) => !held.values.includes(value)) }
		: domain;
}

/**
 * The cells each tier field's size-scoped tiers are verified at, on one operation of a row bound
 * to its catalog schema (G16): `{resolution: {"8K": {size: ["1:1"]}}}` on Kling 4.0. The ranking
 * and the shipped row read the same map, so a default is always a cell Siluet can verify.
 */
export function verifiedTiers(
	model: string,
	operation: string,
	catalog: string | null | undefined,
): Readonly<Record<string, VerifiedTiers>> {
	const verified: Record<string, Record<string, Record<string, string[]>>> = {};
	for (const tier of documentedTiers)
		if (
			tier.size !== undefined &&
			tier.model === model &&
			tier.operation === operation &&
			tier.schemaSha256 === catalog
		) {
			const field = verified[tier.field] ?? {};
			verified[tier.field] = field;
			field[tier.value] = { size: [...(field[tier.value]?.size ?? []), tier.size] };
		}
	return verified;
}
