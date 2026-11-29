// What a derived Poyo.ai image Review states and binds (catalog engine spec, "Families and
// admission", "Gallery size limits" and condition 5). Review shows each part, and the Review
// terms bind them, so a change to any of them makes an unclaimed Review stale.

import { galleryMegapixels } from "../gallery/limits";
import { combinationApplies } from "../media-catalog/combination";
import { derivedVerifiedOperations } from "../media-catalog/derived-verified";
import { poyoAccessNote } from "../media-catalog/eligibility";
import { d4Wording } from "../media-catalog/filtering";
import { queueRevision, queueRevisionDate } from "../media-catalog/image-queue";
import type { QueueReferences, QueueRow, ValueMatch } from "../media-catalog/queue-row";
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
	const classes = verified.classes.join(" and ");
	return `${row.key.model} is verified on Poyo.ai for ${classes} options. ${schemaSentence}`;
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

export type DerivedWording = {
	readonly samePath: string;
	/** The D4 disclosure an open-absent row binds; none for a declared row. */
	readonly d4: readonly string[];
	readonly gallery: string;
	readonly access: string;
	/** An edit's: what Queue sends and who fetches it, the order and the reference limit. */
	readonly edit?: {
		readonly disclosure: readonly string[];
		readonly order: string;
		readonly limit: string;
	};
};

/** Everything a derived Review shows and binds besides the request and its price. */
export function derivedWording(row: QueueRow): DerivedWording {
	return {
		samePath: verifiedSentence(row) ?? samePathSentence,
		d4: d4Wording("poyo", row.d4) ?? [],
		gallery: galleryStatement,
		access: poyoAccessNote,
		...(row.references && {
			edit: {
				disclosure: editDisclosure("poyo"),
				order: orderSentence(row.references),
				limit: referenceLimitSentence(row.references),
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
