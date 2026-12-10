import { open } from "node:fs/promises";
import { fixtureLayout, fixtureSamples, words } from "./m1-mp4";

const MiB = 1024 * 1024;

/** The fixed-workload cases have the same tables, chunk count and maximum sample size. */
const fixed = (attached: number, media: number) => ({
	attached,
	sizes: [MiB, ...Array.from({ length: 95 }, () => Math.floor((media - MiB) / 95))],
	fullTables: false,
});

export const mp4BudgetCases = {
	"15MB": fixed(15_000_000, 14_000_000),
	"30MB": fixed(30_000_000, 29_000_000),
	"60MB": fixed(60_000_000, 48_000_000),
	maximum: {
		attached: 60_000_000,
		sizes: [8 * MiB, 8 * MiB, ...Array<number>(898).fill(32 * 1024)],
		fullTables: true,
	},
};

export async function writeMp4BudgetFixture(
	path: string,
	{ attached, sizes, fullTables }: (typeof mp4BudgetCases)[keyof typeof mp4BudgetCases],
) {
	const coded = fixtureSamples();
	const firstPicture = coded[0].subarray(4 + coded[0].readUInt32BE());
	const { ftyp, moov, mediaBytes } = fixtureLayout({
		sizes,
		chunkCounts: sizes.map(() => 1),
		wide: true,
		fullTables,
		...(fullTables && { movieBytes: 4 * MiB }),
	});
	const header = (type: string, length: number) =>
		Buffer.concat([words(length), Buffer.from(type)]);
	const file = await open(path, "wx", 0o600);
	let position = 0;
	async function write(bytes: Buffer) {
		let at = 0;
		while (at < bytes.length) {
			const { bytesWritten } = await file.write(bytes, at, bytes.length - at, position);
			if (!bytesWritten) throw new Error("Cannot write the measurement fixture.");
			at += bytesWritten;
			position += bytesWritten;
		}
	}
	try {
		await write(ftyp);
		await write(moov);
		await write(header("mdat", 8 + mediaBytes));
		const fillerBytes = Buffer.alloc(MiB, 0xff);
		for (const [i, size] of sizes.entries()) {
			const sample = fullTables && i > 0 ? firstPicture : coded[i];
			const extra = size - sample.length;
			if (extra < 6) throw new Error("The authored sample does not fit its measurement size.");
			await write(sample);
			// A filler NAL grows the actual sample payload without adding NALs or table rows.
			await write(Buffer.concat([words(extra - 4), Buffer.of(12)]));
			let fill = extra - 6;
			while (fill > 0) {
				const length = Math.min(fill, fillerBytes.length);
				await write(fillerBytes.subarray(0, length));
				fill -= length;
			}
			await write(Buffer.of(0x80));
		}
		const topLevelPadding = attached - position;
		if (topLevelPadding < 8) throw new Error("The fixture exceeds its attached size.");
		await write(header("free", topLevelPadding));
		await file.truncate(attached);
	} finally {
		await file.close();
	}
	return {
		attached,
		mediaBytes,
		movieBytes: moov.length,
		samples: sizes.length,
		largestSample: Math.max(...sizes),
	};
}
