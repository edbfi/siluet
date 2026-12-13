import { fixtureLayout, mdia, stbl, trak, words } from "./m1-mp4";
import {
	appendChild,
	box,
	h264Aac,
	locate,
	payload,
	replaceBox,
	rewrite,
	setAudioConfig,
	setField,
} from "./mp4-boxes";

/** Add one AAC chunk per access unit. The video layout determines the final offsets. */
export function budgetAudio(video: Buffer, fullTables: boolean) {
	const clip = h264Aac();
	const table = "moov/trak#1/mdia/minf/stbl";
	const first = payload(clip, `${table}/stco`).readUInt32BE(8);
	const size = payload(clip, `${table}/stsz`).readUInt32BE(12);
	// Repeat the authored access unit with its Lavc fill. For the highest sample count,
	// use a 960-sample silent SCE (no bands), FIL(count 1, EXT_FILL 0xf), END and one pad bit.
	const unit = fullTables ? Buffer.from("00c8000610fe", "hex") : clip.subarray(first, first + size);
	const frameLength = fullTables ? 960 : 1024;
	const seconds = fullTables ? 15 : 4;
	const priming = fullTables ? 17 : 1;
	const samples = Math.ceil((seconds * 48_000) / frameLength) + priming;

	// Keep the audio track alone so fixtureLayout builds the same wide chunk and
	// optional per-sample tables as for video. Replace the template's roll groups.
	let source = fullTables ? setAudioConfig(clip, Buffer.of(0x11, 0x8c)) : clip;
	source = replaceBox(source, trak, null);
	source = replaceBox(source, `${stbl}/sgpd`, null);
	source = replaceBox(source, `${stbl}/sbgp`, null);
	const sizes = Array<number>(samples).fill(unit.length);
	let { moov } = fixtureLayout({
		source,
		sizes,
		chunkCounts: sizes.map(() => 1),
		wide: true,
		fullTables,
	});
	// Both video anchors use a 1 kHz movie clock. Audio media ticks are at 48 kHz.
	moov = setField(moov, `${trak}/tkhd`, 20, seconds * 1000);
	moov = setField(moov, `${mdia}/mdhd`, 16, samples * frameLength);
	moov = rewrite(moov, `${trak}/edts/elst`, () =>
		words(0, 1, seconds * 1000, priming * frameLength, 0x10000),
	);
	moov = rewrite(moov, `${stbl}/stts`, () =>
		fullTables
			? words(0, samples, ...sizes.flatMap(() => [1, frameLength]))
			: words(0, 1, samples, frameLength),
	);
	return {
		source: appendChild(
			setField(video, "moov/mvhd", 96, 3),
			"moov",
			box("trak", payload(moov, trak)),
		),
		samples,
		data: Buffer.alloc(samples * unit.length, unit),
		place(movie: Buffer, start: number) {
			const offsets = locate(movie, `${table}/co64`).at(-1);
			if (!offsets) throw new Error("Missing audio chunk offsets.");
			for (let i = 0; i < samples; i++)
				movie.writeBigUInt64BE(
					BigInt(start + i * unit.length),
					offsets.start + offsets.header + 8 + i * 8,
				);
		},
	};
}
