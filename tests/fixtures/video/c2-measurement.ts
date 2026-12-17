import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	addC2PrefixSei,
	c2SampleTable,
	changeC2Arrays,
	prefixSei,
	writeC2BoundClip,
} from "./c2-hevc";
import { rewrite } from "./mp4-boxes";
import { fileIdentity, writeRepeatedVideoClip, writeTextFrameClip } from "./text-frame-mp4";

export const c2Cases = ["playable", "maxima", "slices"] as const;
export type C2Case = (typeof c2Cases)[number] | "control";

function lengthPrefixed(nal: Buffer) {
	const size = Buffer.alloc(4);
	size.writeUInt32BE(nal.length);
	return Buffer.concat([size, nal]);
}

// Structural stress only. Spend one NAL on the whole SEI allowance, then parse
// 63 independent slice headers per picture, each with a 256-byte extension.
// Three slices also fill the 4 KiB read window. A fourth would exceed 64 MiB.
function sliceGop(source: Buffer) {
	const configured = changeC2Arrays(source, (_, arrays) => {
		const pps = arrays[2].subarray(7);
		if (pps.toString("hex") !== "c073c109") throw new Error("Unexpected 60 fps PPS.");
		pps[2] &= ~1; // Disable wavefront entry points.
		pps[3] |= 4; // slice_segment_header_extension_present_flag
		return arrays;
	});
	const sei = lengthPrefixed(prefixSei(4076));
	const samples = Array.from({ length: 60 }, (_, frame) => {
		const slices = Array.from({ length: 63 }, (_, address) => {
			// IDR at the start of each GOP, otherwise an intra slice with
			// an eight-bit POC, empty inline reference set and no temporal MVP.
			const idr = frame === 0;
			const location = address ? address.toString(2).padStart(11, "0") : "";
			const order = idr ? "" : `${frame.toString(2).padStart(8, "0")}0110`;
			const picture = `${address ? "0" : "1"}${idr ? "0" : ""}1${location}011${order}`;
			// QP delta 0, ue(256), extension bytes, alignment and opaque picture data.
			const bits = `${picture}100000000100000001${"10101010".repeat(256)}1`;
			const header = Buffer.from(
				bits.match(/.{1,8}/g)?.map((b) => Number.parseInt(b.padEnd(8, "0"), 2)) ?? [],
			);
			const payload = Buffer.alloc(address < 3 ? 4096 : header.length + 1, 0x55);
			header.copy(payload);
			return lengthPrefixed(Buffer.concat([Buffer.from([idr ? 40 : 2, 1]), payload]));
		});
		return Buffer.concat([sei, ...slices]);
	});
	const media = rewrite(configured, "mdat", () => Buffer.concat(samples));
	return rewrite(media, `${c2SampleTable}/stsz`, (sizes) => {
		for (const [i, sample] of samples.entries()) sizes.writeUInt32BE(sample.length, 12 + i * 4);
		return sizes;
	});
}

export async function writeC2Measurement(path: string, kind: C2Case) {
	const shape = { seconds: kind === "playable" ? 30 : 31, fps: 60 as const };
	if (kind === "control")
		return { kind, ...(await writeTextFrameClip(path, { ...shape, width: 1440, height: 1440 })) };
	const source = addC2PrefixSei(readFileSync(join(import.meta.dir, "c2-main10-60.mp4")));
	// Keep 960-sample AAC for the maximum sample-table loads. The 30 s
	// seek journey uses the ordinary 1024-sample AAC-LC configuration.
	const frameLength = kind === "playable" ? 1024 : 960;
	const clip =
		kind === "maxima"
			? await writeC2BoundClip(path)
			: await writeRepeatedVideoClip(
					path,
					kind === "slices" ? sliceGop(source) : source,
					{ ...shape, width: 1920, height: 1080 },
					{ frameLength },
				);
	return {
		kind,
		...clip,
		...(await fileIdentity(path)),
		codec: "hevc-main10" as const,
		colour: "bt709" as const,
		encoding: {
			video: "HEVC Main 10, Main tier Level 4.1, 10-bit 4:2:0",
			audio: `AAC-LC, mono, 48 kHz, ${frameLength} PCM samples per access unit`,
			colour: "Limited range BT.709 (1,1,1,0)",
			configurationSeiBytes: 2250,
			nalsPerSample: kind === "playable" ? 2 : 64,
			slicesPerSample: kind === "slices" ? 63 : 2,
			seiBytesPerSample: kind === "playable" ? 0 : 4096,
			sliceExtensionBytes: kind === "slices" ? 256 : 0,
		},
	};
}
