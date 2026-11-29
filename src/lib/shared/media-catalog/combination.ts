// How a queue row's combinations name values: a listed value by equality, any canonical custom
// size (optionally narrowed), or any value at all, for a field that may not be sent beside another
// choice. The browser's composer and Review and the server's draft check share it.
import { isCustomSizeMatch, matchesCustomSize } from "./custom-size";
import type { QueueCombination, ValueMatch } from "./queue-row";

const isAny = (match: ValueMatch): match is { readonly any: true } =>
	!!match &&
	typeof match === "object" &&
	!Array.isArray(match) &&
	(match as { any?: unknown }).any === true;

/** Whether a chosen value (undefined when the field is left out) is one the matcher names. */
export function matchesValue(match: ValueMatch, value: unknown) {
	if (value === undefined) return false;
	if (isAny(match)) return true;
	if (isCustomSizeMatch(match)) return matchesCustomSize(match, value);
	return match === value;
}

/** Whether a combination applies to the chosen options: every `when` field matches. */
export const combinationApplies = (
	{ when }: Pick<QueueCombination, "when">,
	options: Readonly<Record<string, unknown>>,
) => Object.entries(when).every(([wire, match]) => matchesValue(match, options[wire]));

/** Whether one value is among a list of refused matchers. */
export const refusedBy = (matches: readonly ValueMatch[] | undefined, value: unknown) =>
	!!matches?.some((match) => matchesValue(match, value));

/** A matcher as Review and errors say it. */
export function matchLabel(match: ValueMatch) {
	if (isAny(match)) return "any value";
	if (isCustomSizeMatch(match)) return "a custom size";
	return String(match);
}
