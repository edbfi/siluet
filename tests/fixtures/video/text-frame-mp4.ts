import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import {
	movieByteLimit,
	videoByteLimit,
} from "../../../src/lib/server/services/video-media/limits";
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
} from "./mp4-boxes";

const audioTemplate = h264Aac();
const videoTrack = "moov/trak";
const audioTrack = "moov/trak#1";
const samplesTable = "mdia/minf/stbl";
const audioSampleRate = 48_000;
const timescale = 1000;

function words(...values: number[]) {
	const bytes = Buffer.alloc(values.length * 4);
	for (const [index, value] of values.entries()) bytes.writeUInt32BE(value, index * 4);
	return bytes;
}

function table(bytes: Buffer, track: string, type: string, values: number[]) {
	return replaceBox(bytes, `${track}/${samplesTable}/${type}`, box(type, words(0, ...values)));
}

function freeHeader(size: number) {
	const header = Buffer.alloc(8);
	header.writeUInt32BE(size);
	header.write("free", 4, "ascii");
	return header;
}

export async function fileIdentity(path: string) {
	const hash = createHash("sha256");
	let bytes = 0;
	for await (const chunk of createReadStream(path)) {
		hash.update(chunk);
		bytes += chunk.length;
	}
	return { sha256: hash.digest("hex"), bytes };
}

export type ClipShape = {
	width: number;
	height: number;
	seconds: number;
	fps: 24 | 60;
};

export type BoundOverride = {
	bytes?: number;
	moovBytes?: number;
	videoSamples?: number;
	audioSamples?: number;
	frameLength?: 960 | 1024;
	interleave?: boolean;
};

function audioFrameLength(fps: ClipShape["fps"], overrides: BoundOverride) {
	return overrides.frameLength ?? (fps === 60 ? 960 : 1024);
}

/** Uses the authored closed AVC GOP for the requested frame. */
export async function writeTextFrameBounds(
	path: string,
	shape: ClipShape,
	overrides: BoundOverride = {},
) {
	const { width, height, fps } = shape;
	// The authored portrait GOP has 24 frames. Keep its pictures and IDRs,
	// retiming the SPS and sample table together for the M8a 60 fps case.
	const gopFrames = width === 1080 && height === 1920 ? 24 : fps;
	const authored = Buffer.from(
		await Bun.file(
			join(import.meta.dir, "text-frames", `${width}x${height}-${gopFrames}.mp4`),
		).arrayBuffer(),
	);
	const source =
		gopFrames === fps
			? authored
			: rewrite(authored, `${videoTrack}/${samplesTable}/stsd/avc1/avcC`, (config) => {
					// In this SPS the VUI time_scale is shifted right by one bit (48 -> 120).
					if (config.subarray(18, 36).toString("hex") !== "016a040402800000030080000018078c1950")
						throw new Error("Unexpected portrait AVC timing.");
					config[31] = fps;
					return config;
				});
	return writeRepeatedVideoClip(path, source, shape, overrides, undefined, gopFrames);
}

/** Transfer and playback checks also need the identity of the complete file. */
export async function writeTextFrameClip(
	path: string,
	shape: ClipShape,
	overrides: BoundOverride = {},
) {
	const fixture = await writeTextFrameBounds(path, shape, overrides);
	return {
		...fixture,
		...(await fileIdentity(path)),
		encoding: {
			video: "AVC Constrained Baseline Level 4.2, 8-bit 4:2:0",
			audio: `AAC-LC, mono, 48 kHz, ${audioFrameLength(shape.fps, overrides)} PCM samples per access unit`,
			colour: "Limited range, BT.709 matrix, unspecified primaries and transfer in SPS",
		},
	};
}

/** Repeat one closed GOP, with optional per-sample NALs, and add silent AAC-LC. */
export async function writeRepeatedVideoClip(
	path: string,
	source: Buffer,
	shape: ClipShape,
	overrides: BoundOverride,
	samplePrefix?: Buffer,
	gopFrames = shape.fps,
) {
	const { seconds, fps } = shape;
	const combined = fps === 60;
	const frameLength = audioFrameLength(fps, overrides);
	const priming = combined ? 17 : 1;
	const audioThrough = (second: number) =>
		Math.ceil((second * audioSampleRate) / frameLength) + priming;
	const audioSamples = overrides.audioSamples ?? audioThrough(seconds);
	const videoSamples = overrides.videoSamples ?? fps * seconds;
	const stsz = payload(source, `${videoTrack}/${samplesTable}/stsz`);
	let gop = payload(source, "mdat");
	const gopSizes = Array.from({ length: gopFrames }, (_, i) => stsz.readUInt32BE(12 + i * 4));
	if (stsz.readUInt32BE(8) !== gopFrames || gopSizes.reduce((a, b) => a + b) !== gop.length)
		throw new Error("The authored GOP must be one chunk of variable-sized samples.");
	if (samplePrefix) {
		let at = 0;
		gop = Buffer.concat(
			gopSizes.flatMap((size, index) => {
				const sample = gop.subarray(at, at + size);
				at += size;
				gopSizes[index] += samplePrefix.length;
				return [samplePrefix, sample];
			}),
		);
	}
	const videoSizes = Array.from({ length: videoSamples }, (_, i) => gopSizes[i % gopFrames]);
	const videoBytes = videoSizes.reduce((a, b) => a + b);
	// A single long-window SCE with no scale-factor bands, then END. A zero spectral frame
	// decodes to silence at either AAC-LC frame length in the AudioSpecificConfig.
	const silence = Buffer.from("00c80007", "hex");
	const audio = Buffer.concat(Array.from({ length: audioSamples }, () => silence));
	const ftyp = topLevelBox(source, "ftyp");
	let template = topLevelBox(source, "moov");
	const audioFields = setAudioConfig(
		audioTemplate,
		Buffer.from([0x11, frameLength === 960 ? 0x8c : 0x88]),
	);
	const audioTrak = Buffer.from(payload(audioFields, audioTrack));
	template = appendChild(template, "moov", box("trak", audioTrak));
	const time = Math.round(seconds * timescale);
	const videoScale = fps * 512;
	template = setField(template, "moov/mvhd", 16, time);
	template = setField(template, "moov/mvhd", 96, 3);
	template = replaceBox(template, `${videoTrack}/edts`, null);
	template = setField(template, `${videoTrack}/tkhd`, 20, time);
	template = setField(template, `${videoTrack}/mdia/mdhd`, 12, videoScale);
	template = setField(template, `${videoTrack}/mdia/mdhd`, 16, videoSamples * 512);
	template = table(template, videoTrack, "stts", [1, videoSamples, 512]);
	template = table(template, videoTrack, "stsz", [0, videoSamples, ...videoSizes]);
	const sync = Array.from(
		{ length: Math.ceil(videoSamples / gopFrames) },
		(_, i) => i * gopFrames + 1,
	);
	template = table(template, videoTrack, "stss", [sync.length, ...sync]);
	template = setField(template, `${audioTrack}/tkhd`, 20, time);
	template = setField(template, `${audioTrack}/mdia/mdhd`, 16, audioSamples * frameLength);
	template = replaceBox(
		template,
		`${audioTrack}/edts/elst`,
		box("elst", words(0, 1, time, priming * frameLength, 0x10000)),
	);
	template = table(template, audioTrack, "stts", [1, audioSamples, frameLength]);
	template = table(template, audioTrack, "stsz", [silence.length, audioSamples]);
	template = replaceBox(template, `${audioTrack}/${samplesTable}/sgpd`, null);
	template = replaceBox(template, `${audioTrack}/${samplesTable}/sbgp`, null);

	// WebKit can stall on a whole video track followed by all its audio.
	// Interleave one-second chunks for playback, keeping the verifier controls byte-identical.
	const count = overrides.interleave ? seconds : 1;
	if (
		overrides.interleave &&
		(!Number.isInteger(seconds) ||
			seconds < 1 ||
			videoSamples !== seconds * fps ||
			audioSamples !== audioThrough(seconds))
	)
		throw new Error("Interleaving needs whole seconds with the original sample counts.");
	const frames = videoSamples / count;
	const chunks = [];
	let offset = 0;
	let audioStart = 0;
	for (let i = 0; i < count; i++) {
		const videoOffset = offset;
		offset += videoSizes.slice(i * frames, (i + 1) * frames).reduce((a, b) => a + b);
		// Round each boundary on the full timeline, including priming in the first chunk.
		const end = i + 1 === count ? audioSamples : audioThrough(i + 1);
		const sound = audio.subarray(audioStart * silence.length, end * silence.length);
		chunks.push({ videoOffset, audioOffset: offset, sound, samples: end - audioStart });
		offset += sound.length;
		audioStart = end;
	}
	template = table(template, videoTrack, "stsc", [1, 1, frames, 1]);
	template = table(template, audioTrack, "stsc", [
		count,
		...chunks.flatMap(({ samples }, i) => [i + 1, samples, 1]),
	]);
	const placeholders = [count, ...Array(count).fill(0)];
	template = table(template, videoTrack, "stco", placeholders);
	template = table(template, audioTrack, "stco", placeholders);
	const moovBytes = overrides.moovBytes ?? (combined ? movieByteLimit : template.length);
	const moovPadding = moovBytes - template.length;
	const videoAt = ftyp.length + moovBytes + 8;
	template = table(template, videoTrack, "stco", [
		count,
		...chunks.map(({ videoOffset }) => videoAt + videoOffset),
	]);
	template = table(template, audioTrack, "stco", [
		count,
		...chunks.map(({ audioOffset }) => videoAt + audioOffset),
	]);
	template.writeUInt32BE(moovBytes);
	const mediaHeader = words(8 + videoBytes + audio.length, 0x6d646174);
	const bodyBytes = overrides.bytes ?? videoByteLimit;
	const freeBytes = bodyBytes - (videoAt + videoBytes + audio.length);
	const file = await open(path, "wx", 0o600);
	try {
		await file.writeFile(Buffer.concat([ftyp, template]));
		let mediaAt = ftyp.length + template.length;
		if (moovPadding) {
			await file.write(freeHeader(moovPadding), 0, 8, mediaAt);
			mediaAt += moovPadding;
		}
		await file.write(mediaHeader, 0, 8, mediaAt);
		// Portrait chunks can split the 24-frame GOP at 60 fps.
		let gopAt = 0;
		for (const { videoOffset, audioOffset, sound } of chunks) {
			for (let at = videoOffset; at < audioOffset; ) {
				const size = Math.min(audioOffset - at, gop.length - gopAt);
				await file.write(gop, gopAt, size, videoAt + at);
				at += size;
				gopAt = (gopAt + size) % gop.length;
			}
			await file.write(sound, 0, sound.length, videoAt + audioOffset);
		}
		await file.write(freeHeader(freeBytes), 0, 8, bodyBytes - freeBytes);
		await file.truncate(bodyBytes);
	} finally {
		await file.close();
	}
	return {
		...shape,
		moovBytes,
		videoSamples,
		audioSamples,
		encodedSampleBytes: videoBytes + audio.length,
		paddingBytes: moovPadding + freeBytes,
	};
}
