// What every pricing feed shares: the 30-day evidence window and the record and instant checks.
export const pricingMaxAgeMs = 30 * 24 * 60 * 60 * 1_000;

export function isPricingRecord(value: unknown): value is Record<string, unknown> {
	if (!value || typeof value !== "object") return false;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

export function hasKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
	return (
		isPricingRecord(value) &&
		Object.keys(value).length === keys.length &&
		keys.every((key) => Object.hasOwn(value, key))
	);
}

export function parsePricingInstant(value: unknown): number {
	if (typeof value !== "string") return Number.NaN;
	const isoInstant =
		/^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
	const match = isoInstant.exec(value);
	if (!match) return Number.NaN;
	const day = Date.parse(`${match[1]}T00:00:00Z`);
	if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== match[1]) {
		return Number.NaN;
	}
	return Date.parse(value);
}

export function isPricingClock(nowMs: number): boolean {
	return Number.isSafeInteger(nowMs) && nowMs >= 0 && nowMs <= 8_640_000_000_000_000;
}
