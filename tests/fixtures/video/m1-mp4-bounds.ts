import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { avc1, fixtureLayout, fixtureSamples, m1Clip, words } from "./m1-mp4";
import { budgetAudio } from "./m2-mp4-bounds";
import { replaceBox } from "./mp4-boxes";

const MiB = 1024 * 1024;

// FFmpeg 9.1: -f lavfi -i color=black:size=854x480:rate=60 -frames:v 2 -an
// -c:v libx264 -threads 2 -pix_fmt yuv420p -crf 35
// -x264-params keyint=1:level=6.2:force-cfr=1 -video_track_timescale 12000 -movflags +faststart
// The two independent IDRs have idr_pic_id 0 and 1 (H.264 §7.4.3 / §7.4.1.2.4).
export const budgetAnchorPath = join(import.meta.dir, "m1-budget-anchor.mp4");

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
	audio = false,
) {
	const source = fullTables ? await readFile(budgetAnchorPath) : m1Clip();
	const coded = fixtureSamples(source);
	const first = coded[0];
	// Keep the first sample's user SEI once, then alternate the encoded IDRs.
	if (fullTables) coded[0] = first.subarray(4 + first.readUInt32BE());
	const video = replaceBox(source, `${avc1}/btrt`, null); // padding changes the muxer's bit rates
	const sound = audio ? budgetAudio(video, fullTables) : null;
	const {
		ftyp,
		moov,
		mediaBytes: videoBytes,
	} = fixtureLayout({
		source: sound?.source ?? video,
		sizes,
		chunkCounts: sizes.map(() => 1),
		wide: true,
		fullTables,
		...(fullTables && { movieBytes: 4 * MiB }),
	});
	sound?.place(moov, ftyp.length + moov.length + 8 + videoBytes);
	const mediaBytes = videoBytes + (sound?.data.length ?? 0);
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
			const sample = i === 0 ? first : coded[i % coded.length];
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
		if (sound) await write(sound.data);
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
		...(sound && { audioSamples: sound.samples }),
		largestSample: Math.max(...sizes),
	};
}
