/** Compare words with their spacing. Bound the work on long drafts. */
export function changes(original: string, proposal: string) {
	const words = (s: string) => s.match(/\s+|\S+/gu) ?? [];
	const before = words(original);
	const after = words(proposal);
	const overlap = Math.min(before.length, after.length);
	let start = 0;
	while (start < overlap && before[start] === after[start]) start++;
	let end = 0;
	while (start + end < overlap && before.at(-1 - end) === after.at(-1 - end)) end++;
	const a = before.slice(start, before.length - end);
	const b = after.slice(start, after.length - end);
	if ((a.length + 1) * (b.length + 1) > 2_000_000) return null;
	const lengths = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
	for (let i = a.length - 1; i >= 0; i--)
		for (let j = b.length - 1; j >= 0; j--)
			lengths[i][j] =
				a[i] === b[j] ? 1 + lengths[i + 1][j + 1] : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
	const result: { kind: "same" | "added" | "removed"; text: string }[] = [];
	if (start) result.push({ kind: "same", text: before.slice(0, start).join("") });
	let i = 0;
	let j = 0;
	while (i < a.length || j < b.length) {
		if (i < a.length && j < b.length && a[i] === b[j]) {
			result.push({ kind: "same", text: a[i++] });
			j++;
		} else if (i < a.length && (j === b.length || lengths[i + 1][j] >= lengths[i][j + 1])) {
			result.push({ kind: "removed", text: a[i++] });
		} else result.push({ kind: "added", text: b[j++] });
	}
	if (end) result.push({ kind: "same", text: before.slice(-end).join("") });
	return result;
}
