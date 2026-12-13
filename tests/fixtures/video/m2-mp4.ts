import { m1Clip, stbl } from "./m1-mp4";
import { box, h264Aac, locate, payload, replaceBox, setField, topLevelBox } from "./mp4-boxes";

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
