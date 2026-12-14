import { m1Clip, stbl, words } from "./m1-mp4";
import {
	box,
	h264Aac,
	locate,
	payload,
	replaceBox,
	rewrite,
	setAudioConfig,
	setField,
	topLevelBox,
} from "./mp4-boxes";

// Keep the AAC chunks in their original positions among now-unreferenced video
// samples. The audio-first variant moves the last audio chunk after M1's AVC.
export function m2Clip(audioFirst = false) {
	const clip = m1Clip();
	let file = replaceBox(h264Aac(), "moov/trak", box("trak", payload(clip, "moov/trak")));
	file = setField(file, "moov/mvhd", 16, 192000);
	file = setField(file, "moov/trak/tkhd", 20, 192000);
	file = setField(file, "moov/trak/edts/elst", 8, 192000);
	file = setField(file, `${stbl}/stco`, 8, file.length + 8);
	file = Buffer.concat([file, topLevelBox(clip, "mdat")]);
	if (audioFirst) {
		const video = box("trak", payload(file, "moov/trak"));
		const audio = box("trak", payload(file, "moov/trak#1"));
		const at = file.indexOf(video);
		if (at < 0 || file.indexOf(audio) !== at + video.length)
			throw new Error("Expected adjacent tracks.");
		Buffer.concat([audio, video]).copy(file, at);
		const path = `${stbl}/stco`;
		const last = payload(file, path).length - 4;
		const start = payload(file, path).readUInt32BE(last);
		const [original] = locate(file, "mdat");
		const tail = file.subarray(start, original.start + original.size);
		file = setField(file, path, last, file.length + 8);
		file = Buffer.concat([file, box("mdat", tail)]);
	}
	return file;
}

export function unsupportedAacClip() {
	const clip = m2Clip();
	// Change the first AAC access unit's EXT_FILL to an unsupported extension.
	const offset = payload(clip, "moov/trak#1/mdia/minf/stbl/stco").readUInt32BE(8);
	clip[offset + 1] |= 0x40;
	return clip;
}

export function trimmedLowRateClip() {
	// One chunk of silent mono AAC-LC units with a nonzero EXT_FILL. The last
	// access unit ends at 15 seconds. The edit only plays two seconds.
	const audio = "moov/trak#1/mdia";
	const table = `${audio}/minf/stbl`;
	const unit = Buffer.from("00c8000610fe", "hex");
	let file = setAudioConfig(m2Clip(), Buffer.of(0x15, 0x88));
	file = setField(file, "moov/mvhd", 16, 96_000);
	file = setField(file, "moov/trak/tkhd", 20, 96_000);
	file = setField(file, "moov/trak/edts/elst", 8, 96_000);
	file = setField(file, `${audio}/mdhd`, 12, 8000);
	file = setField(file, `${audio}/mdhd`, 16, 120_000);
	file = setField(file, `${table}/stsd/mp4a`, 24, 8000 * 65536);
	file = setField(file, `${table}/sbgp`, 12, 118);
	file = rewrite(file, `${table}/stts`, () => words(0, 2, 117, 1024, 1, 192));
	file = rewrite(file, `${table}/stsz`, () => words(0, unit.length, 118));
	file = rewrite(file, `${table}/stsc`, () => words(0, 1, 1, 118, 1));
	file = rewrite(file, `${table}/stco`, () => words(0, 1, 0));
	file = setField(file, `${table}/stco`, 8, file.length + 8);
	return Buffer.concat([file, box("mdat", Buffer.alloc(118 * unit.length, unit))]);
}
