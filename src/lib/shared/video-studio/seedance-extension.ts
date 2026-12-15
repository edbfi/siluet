/** M8a local qualification only. The output duration includes the entire source. */
export type ExtensionModel = "seedance-2-5" | "seedance-2-5-flash";
type CountedDuration = { numerator: string; denominator: string } | null | undefined;

const maximumTotal = 30;

function measuredSeconds(source: CountedDuration) {
	if (!source) return null;
	const { numerator, denominator } = source;
	// The parser reduces a single timeline with a 32-bit timescale and at most 15 seconds.
	if (
		typeof numerator !== "string" ||
		typeof denominator !== "string" ||
		!/^[1-9]\d{0,10}$/.test(numerator) ||
		!/^[1-9]\d{0,9}$/.test(denominator)
	)
		return null;
	const num = BigInt(numerator);
	const den = BigInt(denominator);
	return den <= 0xffffffffn && num >= 2n * den && num <= 15n * den ? { num, den } : null;
}

export function extensionDuration(value: unknown): value is number {
	return (
		typeof value === "number" && Number.isInteger(value) && value >= 4 && value <= maximumTotal
	);
}

export function extensionSeed(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= -1 && value <= 0xffffffff;
}

export function validExtensionTotal(source: CountedDuration, total: unknown): total is number {
	const seconds = measuredSeconds(source);
	return !!seconds && extensionDuration(total) && BigInt(total) * seconds.den > seconds.num;
}

/** Pass the old selection on replacement. Null requires an explicit new choice. */
export function extensionTotals(source: CountedDuration, previous?: number | null) {
	const seconds = measuredSeconds(source);
	if (!seconds) return null;
	const minimum = Math.max(4, Number(seconds.num / seconds.den) + 1);
	const choices = Array.from({ length: maximumTotal - minimum + 1 }, (_, i) => i + minimum);
	const selected =
		previous === undefined ? minimum : validExtensionTotal(source, previous) ? previous : null;
	return { choices, minimum, selected };
}
