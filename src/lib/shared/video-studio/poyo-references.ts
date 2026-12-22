// Ordered image references on Poyo.ai reference-to-video rows (G8b; catalog engine spec,
// "References"). A reference note may quote how the prompt names each image: a template with its
// first index, such as H3 Max's `Image {n}` from 1 or Grok's `<IMAGE_{n}>` from 0. G8b sends
// public links only; Siluet never opens them.
import { parseReferenceUrl } from "../image-studio/references";

/** The video reference modes (G8b): the operations that send ordered image references. */
export const referenceOperations: readonly string[] = [
	"reference-to-video",
	"image-reference-to-video",
];

/** How the prompt names the references, as a bound quote gives it. */
export type ReferenceHint = { readonly template: string; readonly first: number };

/** The prompt's name for the reference in one 1-based slot. */
export const hintToken = (hint: ReferenceHint, slot: number) =>
	hint.template.replace("{n}", String(hint.first + slot - 1));

/**
 * What the composer shows of a row's hint: each slot's token where a bound quote promises the order,
 * otherwise the hint once without mapping it to a slot; nothing without a hint. The browser's rows
 * carry the order only beside a hint.
 */
export function hintDisplay(
	references: {
		readonly order?: { readonly promised: true } | { readonly caveat: true };
		readonly hint?: ReferenceHint;
	},
	slots: number,
): { readonly slots: readonly string[] } | { readonly once: string } | null {
	const { hint, order } = references;
	if (!hint) return null;
	if (order && "promised" in order)
		return { slots: Array.from({ length: slots }, (_, index) => hintToken(hint, index + 1)) };
	return {
		once: `Poyo.ai names references in the prompt as ${hintToken(hint, 1)}, ${hintToken(hint, 2)} and so on.`,
	};
}

/** What the composer, Review and Jobs call each reference, by its 1-based position. */
export const poyoReferenceLabel = (position: number) => `Reference image ${position}`;

/** The hint under each reference field: the URL rule, and that Siluet never opens the link. */
export const poyoReferenceHint =
	"Public HTTP or HTTPS image URL. Siluet sends it to Poyo.ai exactly as entered and never opens it.";

/** The longest link a video request takes. The composer and the request parser share it. */
export const maxLinkLength = 8192;
export const tooLongError = "Shorten each link to 8,192 characters or fewer.";

/** Why a link cannot be sent, read as entered because the parser counts it before trimming. */
export function linkProblem(link: string, invalid: string) {
	if (link.length > maxLinkLength) return tooLongError;
	return parseReferenceUrl(link) ? null : invalid;
}

/** The error key of one reference slot's value, as the composer shows it beside the field. */
export const referenceErrorKey = (position: number) => `reference-${position}`;

/** Why one reference value cannot be sent, or null. Nothing is fetched. */
export function poyoReferenceProblem(position: number, value: string): string | null {
	const label = poyoReferenceLabel(position);
	if (!value.trim()) return `Enter a public URL for ${label.toLowerCase()}.`;
	return linkProblem(value, `${label} requires a public HTTP or HTTPS URL without credentials.`);
}

/** Review names each reference by its position and host; the complete URL never returns. */
export const poyoReferenceLabelsFor = (values: readonly string[]) =>
	values.map(
		(value, index) =>
			`${poyoReferenceLabel(index + 1)} · ${parseReferenceUrl(value)?.hostname ?? "unknown host"}`,
	);

/** How the request preview shows one reference's hidden link. */
export const hiddenReference = (position: number) => `[${poyoReferenceLabel(position)} URL hidden]`;

/**
 * Review's sentence on the prompt's names for the references sent: their tokens from first to last
 * where the order is promised, else the hint once.
 */
export function hintSentence(
	references: Parameters<typeof hintDisplay>[0],
	count: number,
): string | null {
	const shown = hintDisplay(references, count);
	if (!shown) return null;
	if ("once" in shown) return shown.once;
	const [first, last] = [shown.slots[0], shown.slots[shown.slots.length - 1]];
	return count === 1
		? `Poyo.ai names it in the prompt as ${first}.`
		: `Poyo.ai names them in the prompt as ${first} to ${last}, in this order.`;
}
