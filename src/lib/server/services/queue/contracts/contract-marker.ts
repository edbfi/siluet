// A surviving marker only denies authority. Match the same key and value in
// Bun and Turso even in a damaged, deeply nested or duplicate-key contract.
function quotedAscii(text: string) {
	const pattern = [...text].map((char) => {
		const hex = char
			.charCodeAt(0)
			.toString(16)
			.replace(/[a-f]/g, (c) => `[${c}${c.toUpperCase()}]`);
		return `(?:${char}|\\\\u00${hex})`;
	});
	return `"${pattern.join("")}"`;
}
function outcomeMarker(key: string) {
	return new RegExp(`(?:^|[^\\\\])${quotedAscii(key)}[ \\t\\n\\r]*:`);
}
export const pairIntentMarker = outcomeMarker("pairIntent");
export const pairRemovalMarker = outcomeMarker("pairRemoval");
export const pairRemovedMarker = outcomeMarker("pairRemoved");
export function hasPairOutcome(raw: string | null | undefined) {
	return (
		!!raw &&
		(pairIntentMarker.test(raw) || pairRemovalMarker.test(raw) || pairRemovedMarker.test(raw))
	);
}
export function contractMarker(field: string, value: string) {
	return new RegExp(
		`(?:^|[^\\\\])${quotedAscii(field)}[ \\t\\n\\r]*:[ \\t\\n\\r]*${quotedAscii(value)}`,
	);
}
