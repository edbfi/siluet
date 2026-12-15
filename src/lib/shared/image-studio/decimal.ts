import type { QueueField } from "../media-catalog/queue-row";

/** A submitted decimal must already be a JSON number in the native range. */
export function decimalError(field: QueueField, value: unknown, label: string) {
	return typeof value === "number" &&
		Number.isFinite(value) &&
		(field.min === undefined || value >= field.min) &&
		(field.max === undefined || value <= field.max)
		? null
		: `Use a decimal from ${field.min} to ${field.max} for ${label} that can be sent without rounding, or leave it empty.`;
}

// Compare significant digits and their decimal position, including JSON's exponent notation.
// Number(text) alone would silently round an over-precise choice or underflow to zero.
function decimalParts(text: string) {
	const match = /^(-?)(\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
	if (!match || !(match[2] || match[3])) return;
	const [, sign, whole, fraction = "", exponent = "0"] = match;
	const digits = (whole + fraction).replace(/^0+/, "");
	if (!digits) return "0";
	let end = digits.length;
	while (digits[end - 1] === "0") end--;
	return `${sign}${digits.slice(0, end)}e${Number(exponent) + digits.length - fraction.length}`;
}

/** Invalid edits stay as strings so draft validation refuses them instead of reusing a prior number. */
export function decimalOption(text: string) {
	if (!text) return undefined;
	const value = Number(text);
	return Number.isFinite(value) && decimalParts(text) === decimalParts(JSON.stringify(value))
		? value
		: text;
}
