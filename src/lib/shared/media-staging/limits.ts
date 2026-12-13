/**
 * The largest local JPEG or PNG Siluet prepares. The browser refuses a larger file
 * before uploading it, and the server refuses it again with the same words.
 */
export const maxLocalImageBytes = 16 * 1024 * 1024;
export const localImageLimit = "JPEG or PNG up to 16 MiB";
export const localImageLimitRefusal = [
	"The image exceeds the 16 MiB local preparation limit.",
	"Choose a smaller SDR JPEG or PNG.",
] as const;

export const maxLocalWebpBytes = 10_000_000;
export const maxLocalGifBytes = 10_000_000;
export const localGifLimitRefusal = [
	"The GIF exceeds 10 MB.",
	"Export a smaller single-frame GIF or choose a JPEG or PNG.",
] as const;

export const maxWavAttachedBytes = 32_000_000;
export const maxWavSentBytes = 15_000_000;

export const maxMp4AttachedBytes = 60_000_000;
export const maxMp4SentBytes = 50_000_000;

// Add exact durations per position, including repeats. A rounded total can conceal one extra tick.
export function overMiniLimit(durations: readonly { numerator: string; denominator: string }[]) {
	let sum = 0n;
	let scale = 1n;
	for (const duration of durations) {
		const denominator = BigInt(duration.denominator);
		sum = sum * denominator + BigInt(duration.numerator) * scale;
		scale *= denominator;
	}
	return sum > 15n * scale;
}
