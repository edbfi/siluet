import { check } from "./errors";
import { boundedUe, type HevcReader } from "./hevc-nal";

export type ShortTermReference = { delta: number; used: boolean };

/** H.265 §7.3.7. Reconstruct delta POCs so predicted sets use the correct reference order. */
export function shortTermSet(
	read: HevcReader,
	sets: ShortTermReference[][],
	maxReferences: number,
	inSlice: boolean,
) {
	if (sets.length && read.bit()) {
		const back = inSlice ? boundedUe(read, sets.length - 1, "reference picture set index") : 0;
		const previous = sets[sets.length - 1 - back];
		const sign = read.bit() ? -1 : 1;
		const shift = sign * (boundedUe(read, 32767, "reference picture delta") + 1);
		const predicted: ShortTermReference[] = [];
		for (let i = 0; i <= previous.length; i++) {
			const used = Boolean(read.bit());
			const kept = used || read.bit();
			const delta = (previous[i]?.delta ?? 0) + shift;
			if (kept && delta !== 0) predicted.push({ delta, used });
		}
		check(predicted.length <= maxReferences, "HEVC reference picture count");
		return predicted.sort((a, b) => {
			if (a.delta < 0 !== b.delta < 0) return a.delta < 0 ? -1 : 1;
			return Math.abs(a.delta) - Math.abs(b.delta);
		});
	}
	const negative = boundedUe(read, maxReferences, "negative reference picture count");
	const positive = boundedUe(read, maxReferences - negative, "positive reference picture count");
	check((negative + positive) * 2 <= read.remaining(), "HEVC reference picture set ends early");
	const references: ShortTermReference[] = [];
	for (const [count, sign] of [
		[negative, -1],
		[positive, 1],
	]) {
		let delta = 0;
		for (let i = 0; i < count; i++) {
			delta += sign * (boundedUe(read, 32767, "reference picture delta") + 1);
			references.push({ delta, used: Boolean(read.bit()) });
		}
	}
	return references;
}
