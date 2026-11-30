// What a derived Poyo.ai image Review states and binds (catalog engine spec, "Families and
// admission", "Gallery size limits" and condition 5). Review shows each part, and the Review
// terms bind them, so a change to any of them makes an unclaimed Review stale.

import { galleryMegapixels } from "../gallery/limits";
import { combinationApplies } from "../media-catalog/combination";
import { canonicalSize } from "../media-catalog/custom-size";
import { derivedVerifiedOperations } from "../media-catalog/derived-verified";
import { manyReferencesClass, poyoAccessNote, secondRoleClass } from "../media-catalog/eligibility";
import { d4Wording } from "../media-catalog/filtering";
import { queueRevision, queueRevisionDate } from "../media-catalog/image-queue";
import type { QueueField, QueueReferences, QueueRow, ValueMatch } from "../media-catalog/queue-row";
import { fieldLabel } from "./derived";
import { editDisclosure } from "./edit-disclosure";

const schemaSentence = `Options from Poyo.ai's schema dated ${queueRevisionDate} (${queueRevision.slice(0, 7)}).`;

/** The family's verified representative, named on every derived Review of an untested row. */
export const samePathSentence = `Same request path as verified Seedream 5.5 on Poyo.ai. ${schemaSentence} This model was not tested individually.`;

/** A verified representative's own sentence: the classes it was verified for. */
function verifiedSentence(row: QueueRow) {
	const verified = derivedVerifiedOperations.find(
		({ key }) => key.model === row.key.model && key.operation === row.key.operation,
	);
	if (!verified) return null;
	// An input class names what it qualifies itself; an option class reads "… options".
	const inputs = new Set<string>([manyReferencesClass, secondRoleClass]);
	const classes = verified.classes.join(" and ");
	const named = verified.classes.every((name) => inputs.has(name)) ? classes : `${classes} options`;
	return `${row.key.model} is verified on Poyo.ai for ${named}. ${schemaSentence}`;
}

/** No derived request bounds its output, so Review always states Gallery's limit. */
export const galleryStatement = `Gallery saves images up to ${galleryMegapixels} megapixels. A completed billable image over that stays with the provider.`;

/** Order is promised only on a reviewed quote (spec, "One output per request" and §2.4). */
export const orderSentence = (references: QueueReferences) =>
	"promised" in references.order
		? "Poyo.ai uses the references in this order."
		: "Siluet sends the references in this order. Poyo.ai does not say whether order matters for this model.";

/** How many references the row takes, and where Siluet's cap stops short of the documented one. */
export function referenceLimitSentence({ min, max, documentedMax }: QueueReferences) {
	if (documentedMax === null)
		return `Poyo.ai does not document how many references this model accepts. Siluet sends ${min}–${max}.`;
	if (documentedMax > max)
		return `Poyo.ai documents up to ${documentedMax} references for this model. Siluet sends at most ${max} until more are qualified.`;
	return min === max
		? `This model takes exactly ${min} reference${min === 1 ? "" : "s"}.`
		: `This model takes ${min}–${max} references.`;
}

/** Review's caveat under an edit's second-role references: no source states an order (G6b). */
export const guidesCaveat = "Poyo.ai does not say whether the order of reference images matters.";

export type DerivedWording = {
	readonly samePath: string;
	/**
	 * The D4 wording the row binds: an open-absent row's disclosure, a closed-absent row's
	 * acknowledgement; none for a declared row.
	 */
	readonly d4: readonly string[];
	/** The tier Poyo.ai bills this draft at, on a row whose size states its billed tier. */
	readonly tier?: string;
	/** What the provider does for each optional field the draft leaves out, where it says so. */
	readonly defaults?: readonly string[];
	readonly gallery: string;
	readonly access: string;
	/** An edit's: what Queue sends and who fetches it, the order and the reference limit. */
	readonly edit?: {
		readonly disclosure: readonly string[];
		readonly order: string;
		readonly limit: string;
		/** The guides' order caveat, on a row with a second-role input. */
		readonly guides?: string;
	};
};

/**
 * The tier a size is billed at (gpt-image-2.5/2.6 Flare and Sunburst): `auto` at its own tier, a
 * preset at the selected resolution, a custom size by its pixels or the resolution if higher.
 */
export function billedTierSentence(field: QueueField, options: Readonly<Record<string, unknown>>) {
	const rule = field.billedTier;
	if (!rule) return undefined;
	const size = options[field.wire];
	const resolution = typeof options.resolution === "string" ? options.resolution : undefined;
	if (size === "auto") return `Poyo.ai bills auto at the ${rule.auto} tier.`;
	const custom = canonicalSize(size);
	// A listed preset bills at the resolution; a size still being typed has no tier yet.
	if (!custom)
		return resolution && field.values?.some((value) => value === size)
			? `Poyo.ai bills this size at the ${resolution} tier.`
			: undefined;
	const pixels = custom.width * custom.height;
	const byPixels = rule.upTo.find(([bound]) => pixels <= bound)?.[1] ?? rule.above;
	const order = [...rule.upTo.map(([, tier]) => tier), rule.above];
	const tier =
		resolution && order.indexOf(resolution) > order.indexOf(byPixels) ? resolution : byPixels;
	return `Poyo.ai bills ${String(size)} at the ${tier} tier: a custom size is billed by its total pixels, or at the selected resolution if that is higher.`;
}

/**
 * Everything a derived Review shows and binds besides the request and its price. Given the
 * draft's options, it also states the billed tier and each omitted optional field's default.
 */
export function derivedWording(
	row: QueueRow,
	options: Readonly<Record<string, unknown>> = {},
): DerivedWording {
	const tier = row.fields
		.map((field) => billedTierSentence(field, options))
		.find((sentence) => sentence !== undefined);
	const defaults = row.fields.flatMap((field) =>
		field.optional && field.omitted && !Object.hasOwn(options, field.wire)
			? [
					`${fieldLabel(field.wire).replace(/^./, (first) => first.toUpperCase())} left out: ${field.omitted}.`,
				]
			: [],
	);
	return {
		samePath: verifiedSentence(row) ?? samePathSentence,
		d4: d4Wording("poyo", row.d4) ?? [],
		...(tier && { tier }),
		...(defaults.length && { defaults }),
		gallery: galleryStatement,
		access: poyoAccessNote,
		...(row.references && {
			edit: {
				disclosure: editDisclosure("poyo"),
				order: orderSentence(row.references),
				limit: referenceLimitSentence(row.references),
				...(row.guides && { guides: guidesCaveat }),
			},
		}),
	};
}

/** Review's note for a refusal Poyo.ai confirmed for this key; it never blocks Queue. */
export const refusalNote = (refusedAt: number) =>
	`Poyo.ai refused this model for this key on ${new Date(refusedAt).toISOString().slice(0, 10)}.`;

/**
 * The values each field cannot take with the others chosen, under the row's combinations: listed
 * values, a custom-size matcher or `{any: true}`. `refusedBy()` asks whether one value is among them.
 */
export function refusedValues(row: QueueRow, options: Readonly<Record<string, unknown>>) {
	const refused: Record<string, ValueMatch[]> = {};
	for (const combination of row.combinations) {
		if (!combinationApplies(combination, options)) continue;
		for (const [wire, values] of Object.entries(combination.refuses))
			refused[wire] = [...new Set([...(refused[wire] ?? []), ...values])];
	}
	return refused;
}

/**
 * The hint under a Queue that cannot queue yet: which confirmation is missing (R3.3). With neither
 * missing it keeps the shipped cost hint.
 */
export function queueHint(missing: { readonly acknowledgement: boolean; readonly cost: boolean }) {
	if (missing.acknowledgement && missing.cost)
		return "Confirm that filtering is up to Poyo.ai and the unknown cost before queuing.";
	if (missing.acknowledgement) return "Confirm that filtering is up to Poyo.ai before queuing.";
	return "Confirm the unknown cost before queuing.";
}
