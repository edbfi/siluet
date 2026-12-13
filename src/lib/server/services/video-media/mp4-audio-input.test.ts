import { expect, test } from "bun:test";
import {
	avc1,
	fixtureLayout,
	m1Clip,
	mdia,
	stbl,
	trak,
	words,
} from "../../../../../tests/fixtures/video/m1-mp4";
import {
	appendChild,
	box,
	h264Aac,
	payload,
	replaceBox,
	rewrite,
	setAudioConfig,
	setField,
	topLevelBox,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import { UnsupportedVideoError } from "./errors";
import { saveProfile, type VideoProfile } from "./limits";
import { parseMovie } from "./mp4";

const audio = "moov/trak#1";
const minf = `${audio}/mdia/minf`;
const table = `${minf}/stbl`;
const entry = `${table}/stsd/mp4a`;
const esds = `${entry}/esds`;
const m1 = { kind: "mp4-input", layout: "original" } as const;
const m2 = { ...m1, audio: true } as const;

// Give the four-second M1 video its own span after h264Aac's two-second soundtrack.
// Only the movie and the sample locations are needed for these structural checks.
const videoSource = setField(m1Clip(), `${stbl}/stco`, 8, 100_000);
const ftyp = topLevelBox(videoSource, "ftyp");
const mvhd = box("mvhd", payload(videoSource, "moov/mvhd"));
const videoTrack = box("trak", payload(videoSource, trak));
const soundtrack = setField(
	setField(h264Aac(), `${audio}/edts/elst`, 8, 2000),
	`${audio}/tkhd`,
	20,
	2000,
);
const audioTrack = box("trak", payload(soundtrack, audio));
const source = box("moov", mvhd, videoTrack, audioTrack);

function parse(moov: Buffer, profile: VideoProfile = m2) {
	return parseMovie(ftyp, moov, [{ start: 2000, end: 240_000 }], profile);
}

test("only M2 admits optional audio, preserves track order and exposes the sample tables", () => {
	expect(() => parse(source, m1)).toThrow("one video track");
	expect(parse(topLevelBox(videoSource, "moov")).tracks).toHaveLength(1);
	for (const first of [true, false]) {
		const movie = parse(first ? box("moov", mvhd, audioTrack, videoTrack) : source);
		expect(movie.info.duration).toBe(4);
		const sound = movie.tracks[first ? 0 : 1];
		const video = movie.tracks[first ? 1 : 0];
		expect(sound.audio).toEqual({ channels: 1, frameLength: 1024, sampleRate: 48000, plain: true });
		expect(video.audio).toBeNull();
		expect(sound.sizeBox.data).toEqual(payload(source, `${table}/stsz`));
		expect(video.sizeBox.data).toEqual(payload(source, `${stbl}/stsz`));
	}
	expect(() => parse(box("moov", mvhd, audioTrack))).toThrow("one video track");
	expect(() => parse(box("moov", mvhd, videoTrack, videoTrack))).toThrow("one video track");
	expect(() => parse(appendChild(source, "moov", audioTrack))).toThrow("one video track");
});

function longerAudio(milliseconds: number, movie = milliseconds) {
	const ticks = milliseconds * 48 + 1024; // Include the priming sample skipped by the edit.
	let clip = setField(source, "moov/mvhd", 16, movie);
	clip = setField(clip, `${audio}/tkhd`, 20, milliseconds);
	clip = setField(clip, `${audio}/edts/elst`, 8, milliseconds);
	clip = setField(clip, `${audio}/mdia/mdhd`, 16, ticks);
	return setField(clip, `${table}/stts`, 20, ticks - 94 * 1024);
}

test("M2 covers the soundtrack even when the movie header rounds down one tick", () => {
	expect(parse(longerAudio(5200, 5199)).info.duration).toBe(5.2);
	expect(parse(longerAudio(15000)).info.duration).toBe(15);
	const over = longerAudio(15001, 15000);
	expect(() => parse(over)).toThrow("audio presented duration");
	expect(parse(over, saveProfile(15)).info.duration).toBe(15.001);
});

test("M2 reports the full picture with or without a shorter soundtrack", () => {
	const movie = setField(source, `${trak}/edts/elst`, 8, 4001);
	expect(parse(movie).info.duration).toBe(4.001);
	expect(parse(replaceBox(movie, audio, null), m1).info.duration).toBe(4.001);
});

test("M2 checks unedited sound exactly when converting large media and movie clocks", () => {
	// Converting the product of the clocks to a double first can round 15 s above the cap.
	const rate = 250_000_001;
	const movie = 100_000_024;
	let clip = replaceBox(source, `${audio}/edts`, null);
	clip = setField(clip, "moov/mvhd", 12, movie);
	clip = setField(clip, `${trak}/edts/elst`, 8, 4 * movie);
	clip = setField(clip, `${audio}/mdia/mdhd`, 12, rate);
	const sound = (ticks: number, header: number) => {
		let timed = setField(clip, "moov/mvhd", 16, header);
		timed = setField(timed, `${audio}/mdia/mdhd`, 16, ticks);
		return setField(timed, `${table}/stts`, 20, ticks - 94 * 1024);
	};
	expect(parse(sound(15 * rate, 15 * movie - 1)).info.duration).toBe(15);
	expect(() => parse(sound(15 * rate + 1, 15 * movie))).toThrow("audio presented duration");
});

test("audio must be self-contained, separately placed and use at most one rate-one edit", () => {
	expect(() => parse(setField(source, `${minf}/dinf/dref/url `, 0, 0))).toThrow(
		"external media reference",
	);
	expect(() => parse(setField(source, `${table}/stco`, 8, 100_000))).toThrow("overlapping samples");
	expect(() => parse(setField(source, `${table}/stco`, 8, 0))).toThrow("chunk outside media data");
	expect(() => parse(setField(source, `${audio}/edts/elst`, 16, 0))).toThrow("edit rate");
	const leading = rewrite(source, `${audio}/edts/elst`, (data) =>
		Buffer.concat([words(0, 2, 1, 0xffffffff, 0x10000), data.subarray(8)]),
	);
	expect(() => parse(leading)).toThrow("leading empty edit");
	expect(parse(replaceBox(source, `${audio}/edts`, null)).info.duration).toBe(4);
	expect(parse(setField(source, `${audio}/mdia/mdhd`, 16, 96000)).info.duration).toBe(4);
});

test("M2 bounds the priming allowance for explicit AAC rates without changing Save", () => {
	// At 1 kHz, 17 access units could hide over 17 seconds behind a short edit.
	const slow = setAudioConfig(source, Buffer.from("178001f408", "hex"));
	expect(() => parse(setAudioConfig(source, Buffer.from("17800e5a88", "hex")))).toThrow(
		"audio sample rate",
	); // 7,349 Hz
	expect(() => parse(slow)).toThrow("audio sample rate");
	expect(parse(slow, saveProfile(15)).tracks[1].audio?.sampleRate).toBe(1000);
});

test.each([
	["1188", 1024, 48000, 721],
	["118c", 960, 48000, 767],
	["1208", 1024, 44100, 721],
	["17800e5b08", 1024, 7350, 721], // Explicit rate at the input minimum.
] as const)(
	"AAC %s bounds the count before expansion and refuses a long timeline behind a short edit",
	(config, frameLength, rate, limit) => {
		const input = setAudioConfig(source, Buffer.from(config, "hex"));
		const declared = (count: number) => rewrite(input, `${table}/stsz`, () => words(0, 1, count));
		expect(() => parse(declared(limit))).toThrow("chunk map misses samples");
		expect(() => parse(declared(limit + 1))).toThrow("sample count");
		const timed = (ticks: number) => {
			const track = setField(input, `${audio}/mdia/mdhd`, 16, ticks);
			return setField(track, `${table}/stts`, 20, ticks - 94 * 1024);
		};
		// 48,000 media ticks/s even when the AAC rate is 44.1 kHz.
		const edge = 15 * 48000 + Math.floor((17 * frameLength * 48000) / rate);
		expect(parse(timed(edge)).info.duration).toBe(4);
		expect(() => parse(timed(edge + 1))).toThrow("audio media duration");
	},
);

test("M2 requires an exact sound header and a single, fixed-size optional bitrate box", () => {
	const padded = (path: string) =>
		rewrite(source, path, (data) => Buffer.concat([data, Buffer.of(1)]));
	expect(() => parse(padded(`${minf}/smhd`))).toThrow("smhd layout");
	expect(() => parse(setField(source, `${minf}/smhd`, 0, 1))).toThrow("smhd version or flags");
	expect(() => parse(appendChild(source, minf, box("vmhd")))).toThrow("video media header");
	expect(() => parse(padded(`${entry}/btrt`))).toThrow("btrt layout");
	expect(() => parse(appendChild(source, entry, box("btrt", Buffer.alloc(12))))).toThrow("btrt");
	expect(parse(replaceBox(source, `${entry}/btrt`, null)).tracks[1].audio?.plain).toBe(true);
});

test("M2 consumes exactly the nested ES, decoder, config and SL descriptors", () => {
	const change = (index: number, byte: number) =>
		rewrite(source, esds, (data) => {
			data[index] = byte;
			return data;
		});
	// The sample uses four-byte expandable lengths for descriptors 03, 04, 05 and 06.
	for (const at of [8, 16, 34, 44]) {
		const length = payload(source, esds)[at];
		expect(() => parse(change(at, length - 1))).toThrow(UnsupportedVideoError);
		expect(() => parse(change(at, length + 1))).toThrow(UnsupportedVideoError);
	}
	expect(() => parse(change(40, 7))).toThrow("descriptor 6");
	expect(() => parse(change(45, 0))).toThrow("SL");
	expect(() => parse(appendChild(source, esds, Buffer.of(7, 0)))).toThrow("esds");
	// ES_Descriptor.streamDependenceFlag with a syntactically complete dependsOn_ES_ID.
	const dependent = rewrite(source, esds, (data) => {
		data[8] += 2;
		data[11] |= 0x80;
		return Buffer.concat([data.subarray(0, 12), Buffer.of(0, 1), data.subarray(12)]);
	});
	expect(() => parse(dependent)).toThrow("dependent audio stream");
	expect(parse(dependent, saveProfile(15)).info.duration).toBe(4);
	const extra = rewrite(source, esds, (data) => {
		data[8] += 2;
		return Buffer.concat([data, Buffer.of(7, 0)]);
	});
	expect(() => parse(extra)).toThrow("SL");
	expect(parse(extra, saveProfile(15)).info.duration).toBe(4);
});

test("cleaned M2 requires an unpadded joint payload and canonical audio headers", () => {
	// One contiguous audio chunk immediately before the single video chunk.
	let movie = rewrite(source, `${table}/stsz`, () => words(0, 1, 95));
	movie = rewrite(movie, `${table}/stsc`, () => words(0, 1, 1, 95, 1));
	movie = rewrite(movie, `${table}/stco`, () => words(0, 1, 0));
	movie = rewrite(movie, avc1, (data) => data.fill(0, 42, 74));
	for (const track of [trak, audio])
		movie = rewrite(movie, `${track}/mdia/hdlr`, (data) =>
			Buffer.concat([data.subarray(0, 24), Buffer.of(0)]),
		);
	const span = { start: 100_000 - 95, end: 100_000 + payload(videoSource, "mdat").length };
	movie = setField(movie, `${table}/stco`, 8, span.start);
	movie = setField(movie, `${stbl}/stco`, 8, 100_000);
	const cleaned = (bytes: Buffer, media = span) =>
		parseMovie(ftyp, bytes, [media], { ...m2, layout: "cleaned" });
	expect(cleaned(movie).tracks[1].audio?.plain).toBe(true);
	expect(() => cleaned(setField(movie, `${audio}/mdia/mdhd`, 4, 1))).toThrow("mdhd dates");
	expect(() => cleaned(setField(movie, `${audio}/mdia/hdlr`, 12, 1))).toThrow("hdlr");
	expect(() => cleaned(setField(movie, `${table}/stsz`, 8, 94))).toThrow("sbgp");
	expect(() => cleaned(movie, { ...span, start: span.start - 1 })).toThrow("unpadded media data");
});

test("only plain AAC-LC configurations without leftover bytes reach the input sample walker", () => {
	for (const hex of ["118a0000", "118856e598", "118956e500", "1188ab", "118856e50000"]) {
		const movie = setAudioConfig(source, Buffer.from(hex, "hex"));
		expect(() => parse(movie)).toThrow("plain AAC-LC");
		expect(parse(movie, saveProfile(15)).info.duration).toBe(4);
	}
	expect(parse(setAudioConfig(source, Buffer.of(0x11, 0x90))).tracks[1].audio?.channels).toBe(2);
});

const mini = { ...m2, mini: true } as const;

test("Mini alone admits two seconds and measures all three video durations exactly", () => {
	// Keep the 96 frames, doubling the media clock to give 48 fps.
	const faster = setField(videoSource, `${trak}/mdia/mdhd`, 12, 24_576);
	const short = setField(setField(faster, "moov/mvhd", 16, 2000), `${trak}/edts/elst`, 8, 2000);
	const movie = topLevelBox(short, "moov");
	expect(() => parse(movie, m2)).toThrow("movie duration");
	expect(parse(movie, mini).info).toMatchObject({
		duration: 2,
		miniDuration: { numerator: "2", denominator: "1" },
	});
	for (const [path, offset, reason] of [
		["moov/mvhd", 16, "movie duration"],
		[`${trak}/edts/elst`, 8, "presented duration"],
	] as const) {
		expect(() => parse(setField(movie, path, offset, 1999), mini)).toThrow(reason);
		expect(parse(setField(movie, path, offset, 2001), mini).info.miniDuration).toEqual({
			...(path === "moov/mvhd" && { longer: true }),
			numerator: "2001",
			denominator: "1000",
		});
	}
	expect(() => parse(setField(movie, `${trak}/mdia/mdhd`, 12, 24_577), mini)).toThrow(
		"media duration",
	);
	const trimmed = setField(movie, `${trak}/mdia/mdhd`, 12, 12_288);
	expect(parse(trimmed, mini).info).toMatchObject({
		duration: 2,
		miniDuration: { numerator: "4", denominator: "1" },
	});
	expect(parse(source, m2).info).not.toHaveProperty("miniDuration");
});

test("Mini reports composition time without an edit but counts the full media timeline", () => {
	const raw = replaceBox(topLevelBox(videoSource, "moov"), `${trak}/edts`, null);
	// Offset the last three frames by -1,536 ticks, so the presentation ends at 3.875 s.
	const shifted = rewrite(raw, `${stbl}/ctts`, () => words(1 << 24, 2, 93, 0, 3, 0xfffffa00));
	const movie = setField(setField(shifted, "moov/mvhd", 16, 3875), `${trak}/tkhd`, 20, 3875);
	expect(parse(movie, mini).info).toMatchObject({
		duration: 3.875,
		miniDuration: { numerator: "4", denominator: "1" },
	});
});

test("Mini deducts a leading AAC unit only for D6's verified priming exception", () => {
	// The sound edit skips 1,024 samples in both files. Only the second mdhd excludes them.
	let movie = setField(source, "moov/mvhd", 16, 2000);
	movie = setField(movie, `${trak}/edts/elst`, 8, 2000);
	movie = setField(movie, `${trak}/mdia/mdhd`, 12, 24_576);
	expect(parse(movie, mini).info.miniDuration).toEqual({
		numerator: "758",
		denominator: "375",
		longer: true,
	});
	const primed = setField(movie, `${audio}/mdia/mdhd`, 16, 96_000);
	expect(parse(primed, mini).info.miniDuration).toEqual({ numerator: "2", denominator: "1" });
	// A longer movie header counts its extra tick without changing playback.
	expect(parse(setField(primed, "moov/mvhd", 16, 2001), mini).info).toMatchObject({
		duration: 2,
		miniDuration: { numerator: "2001", denominator: "1000", longer: true },
	});
	// One tick of presentation rounding remains countable after the deduction.
	expect(parse(setField(primed, `${audio}/edts/elst`, 8, 2001), mini).info.miniDuration).toEqual({
		numerator: "2001",
		denominator: "1000",
	});
	expect(() => parse(setField(primed, `${audio}/edts/elst`, 12, 1023), mini)).toThrow(
		"stts duration differs from mdhd",
	);
});

test("Mini counts all 15 seconds of 8 kHz audio behind a two-second edit", () => {
	let movie = setAudioConfig(source, Buffer.of(0x15, 0x88));
	movie = setField(movie, "moov/mvhd", 16, 2000);
	movie = setField(movie, `${trak}/edts/elst`, 8, 2000);
	movie = setField(movie, `${audio}/mdia/mdhd`, 12, 8000);
	const timed = (ticks: number) =>
		setField(
			setField(movie, `${audio}/mdia/mdhd`, 16, ticks),
			`${table}/stts`,
			20,
			ticks - 94 * 1024,
		);
	expect(parse(timed(120_000), mini).info).toMatchObject({
		duration: 2,
		miniDuration: { numerator: "15", denominator: "1" },
	});
	expect(parse(timed(120_001), mini).info.miniDuration).toEqual({
		numerator: "120001",
		longer: true,
		denominator: "8000",
	});
	expect(() => parse(timed(120_000 + 17 * 1024 + 1), mini)).toThrow("audio media duration");
});

test("Flash checks presentation ticks even without an edit, while Standard keeps its media duration", () => {
	const raw = replaceBox(topLevelBox(videoSource, "moov"), `${trak}/edts`, null);
	const shifted = (offset: number) =>
		rewrite(raw, `${stbl}/ctts`, () => words(1 << 24, 2, 95, 0, 1, offset));
	expect(parse(shifted(1), m1).info.duration).toBe(4);
	expect(parse(shifted(1), { ...m1, flash: true }).info.duration).toBe(49153 / 12288);
	expect(() => parse(shifted(0xffffffff), { ...m1, flash: true })).toThrow("presented duration");
});

test("Flash counts exactly 15 seconds without rounding across two large timescales", () => {
	const mediaScale = 100_000_001;
	const movieScale = 200_000_026;
	const { moov } = fixtureLayout({ sizes: Array(375).fill(10), chunkCounts: [375] });
	let raw = replaceBox(moov, `${trak}/edts`, null);
	raw = setField(raw, "moov/mvhd", 12, movieScale);
	raw = setField(raw, "moov/mvhd", 16, 15 * movieScale);
	raw = setField(raw, `${trak}/tkhd`, 20, 15 * movieScale);
	raw = setField(raw, `${mdia}/mdhd`, 12, mediaScale);
	raw = setField(raw, `${mdia}/mdhd`, 16, 15 * mediaScale);
	raw = rewrite(raw, `${stbl}/stts`, () => words(0, 2, 374, 4_000_000, 1, 4_000_015));
	raw = rewrite(raw, `${stbl}/ctts`, () => words(0, 1, 375, 0));
	raw = setField(raw, `${stbl}/stco`, 8, 100_000);
	expect(parse(raw, { ...m1, flash: true }).info.duration).toBe(15);
});
