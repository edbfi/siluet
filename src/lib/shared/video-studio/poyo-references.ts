// Ordered image references on Poyo.ai reference-to-video rows (G8b; catalog engine spec,
// "References"). A reference note may quote how the prompt names each image: a template with its
// first index, such as H3 Max's `Image {n}` from 1 or Grok's `<IMAGE_{n}>` from 0.

/** How the prompt names the references, as a bound quote gives it. */
export type ReferenceHint = { readonly template: string; readonly first: number };

/** The prompt's name for the reference in one 1-based slot. */
export const hintToken = (hint: ReferenceHint, slot: number) =>
	hint.template.replace("{n}", String(hint.first + slot - 1));

/**
 * What the composer shows of a row's hint: each slot's token where a bound quote promises the order,
 * otherwise the hint once without mapping it to a slot; nothing without a hint.
 */
export function hintDisplay(
	references: {
		readonly order: { readonly promised: true } | { readonly caveat: true };
		readonly hint?: ReferenceHint;
	},
	slots: number,
): { readonly slots: readonly string[] } | { readonly once: string } | null {
	const { hint } = references;
	if (!hint) return null;
	if ("promised" in references.order)
		return { slots: Array.from({ length: slots }, (_, index) => hintToken(hint, index + 1)) };
	return {
		once: `Poyo.ai names references in the prompt as ${hintToken(hint, 1)}, ${hintToken(hint, 2)} and so on.`,
	};
}
