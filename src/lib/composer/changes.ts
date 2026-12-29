/** Compare words with their spacing. Bound the work on long drafts. */
export function changes(original: string, proposal: string) {
	const words = (s: string) => s.match(/\s+|\S+/gu) ?? [];
	const a = words(original);
	const b = words(proposal);
	if ((a.length + 1) * (b.length + 1) > 160_000) return null;
	const lengths = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
	for (let i = a.length - 1; i >= 0; i--)
		for (let j = b.length - 1; j >= 0; j--)
			lengths[i][j] =
				a[i] === b[j] ? 1 + lengths[i + 1][j + 1] : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
	const result: { kind: "same" | "added" | "removed"; text: string }[] = [];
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
	return result;
}
