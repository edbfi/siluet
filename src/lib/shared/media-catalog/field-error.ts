import type { QueueField } from "./queue-row";

/** Listed choices, switches and numbers have the same limits in both composers. */
export function scalarError(
	field: QueueField,
	value: unknown,
	label: string,
	seedHint?: (field: QueueField) => string | undefined,
) {
	if (field.kind === "enum")
		return field.values?.some((offered) => offered === value)
			? null
			: `Choose a ${label} this model offers.`;
	if (field.kind === "boolean")
		return typeof value === "boolean" ? null : `Choose on or off for ${label}.`;
	// A submitted decimal must already be a JSON number in the native range.
	const numeric =
		typeof value === "number" &&
		(field.kind === "number" ? Number.isFinite(value) : Number.isSafeInteger(value)) &&
		(field.min === undefined || value >= field.min) &&
		(field.max === undefined || value <= field.max);
	if (numeric) return null;
	if (field.kind === "number")
		return `Use a decimal from ${field.min} to ${field.max} for ${label} that can be sent without rounding, or leave it empty.`;
	return field.wire === "seed"
		? (seedHint?.(field) ?? "Use a whole number seed, or leave it empty.")
		: `Use a whole number from ${field.min ?? "any"} to ${field.max ?? "any"} for ${label}.`;
}
