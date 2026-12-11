import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	avc1,
	clipWithSamples,
	fixtureLayout,
	fixtureSamples,
	m1Clip,
	m1MbaffPath,
	m1MultislicePath,
	nal,
	sampleNals,
	stbl,
} from "../../../../../tests/fixtures/video/m1-mp4";
import { box, payload, rewrite, setField } from "../../../../../tests/fixtures/video/mp4-boxes";
import { prepareMp4 } from "./prepare-mp4";
import { verifyVideoFile } from "./verify-video";

const avcC = `${avc1}/avcC`;

async function checkPreparation(bytes: Buffer<ArrayBuffer>, refusal?: string) {
	const scratch = await mkdtemp(join(tmpdir(), "siluet-avc-"));
	try {
		const source = join(scratch, "source.mp4");
		const cleanedPath = join(scratch, "cleaned.mp4");
		await Bun.write(source, bytes);
		const before = await verifyVideoFile(source, 15);
		if (refusal) {
			await expect(prepareMp4(source)).rejects.toThrow(refusal);
			await expect(prepareMp4(source, { cleanedPath })).rejects.toThrow(refusal);
			await expect(stat(cleanedPath)).rejects.toThrow("ENOENT");
		} else {
			expect(await prepareMp4(source)).toMatchObject({ ...before, bytes: bytes.length });
			await prepareMp4(source, { cleanedPath });
			expect(payload(await readFile(cleanedPath), avcC)).toEqual(payload(bytes, avcC));
			expect(await verifyVideoFile(cleanedPath, 15)).toEqual(before);
		}
		expect(await readFile(source)).toEqual(bytes);
	} finally {
		await rm(scratch, { recursive: true, force: true });
	}
}

function ue(value: number) {
	const code = (value + 1).toString(2);
	return code.padStart(code.length * 2 - 1, "0");
}

function bitBytes(bits: string) {
	const padded = bits.padEnd(Math.ceil(bits.length / 8) * 8, "0");
	return Buffer.from(padded.match(/.{8}/g)?.map((byte) => Number.parseInt(byte, 2)) ?? []);
}

function escapeNal(header: number, rbsp: Buffer) {
	const bytes = [header];
	let zeros = 0;
	for (const byte of rbsp) {
		if (zeros === 2 && byte <= 3) {
			bytes.push(3);
			zeros = 0;
		}
		bytes.push(byte);
		zeros = byte === 0 ? zeros + 1 : 0;
	}
	return Buffer.from(bytes);
}

// Small synthetic headers for a High-profile CAVLC track. Slice data stays opaque.
function sequence(id: number, vui = "") {
	const format = `${ue(1)}1100`; // 4:2:0, 8-bit, no transform bypass or scaling lists
	const order = `${ue(0)}${ue(2)}${ue(1)}0`; // 4-bit frame_num, POC type 2, one reference
	const size = `${ue(53)}${ue(29)}111${ue(0)}${ue(5)}${ue(0)}${ue(0)}`; // 854 × 480 cropped
	const rbsp = bitBytes(`${ue(id)}${format}${order}${size}${vui ? `1${vui}` : "0"}1`);
	return escapeNal(0x67, Buffer.concat([Buffer.of(100, 0, 40), rbsp]));
}

function layout(sequences: Buffer[], pictures: string[]) {
	const unit = (bytes: Buffer) => Buffer.concat([Buffer.of(0, bytes.length), bytes]);
	const config = Buffer.concat([
		Buffer.of(1, 100, 0, 40, 0xff, 0xe0 | sequences.length),
		...sequences.map(unit),
		Buffer.of(pictures.length),
		...pictures.map((picture) => unit(Buffer.from(picture, "hex"))),
	]);
	return rewrite(m1Clip(), avcC, () => config);
}

function coded(i: number, pps: number, idr = i === 0) {
	const frame = idr ? "0000" : (i % 16).toString(2).padStart(4, "0");
	const marking = idr ? "100" : ""; // idr_pic_id 0 and two IDR marking flags
	const bits = `1${ue(2)}${ue(pps)}${frame}${marking}1${ue(1)}10101`;
	return nal(escapeNal(idr ? 0x65 : 0x01, bitBytes(bits)));
}

function sequenceClip(change: string) {
	// PPS IDs 0 and 1 select SPS 0. PPS ID 2 selects SPS 1.
	const source = layout([sequence(0), sequence(1)], ["68ce3c80", "68538f20", "6868e3c8"]);
	const nextPps = change === "PPS" ? 1 : change === "SPS" || change.startsWith("IDR") ? 2 : 0;
	const samples = Array.from({ length: 96 }, (_, i) => coded(i, i < 2 ? 0 : nextPps));
	if (change.startsWith("IDR")) samples[2] = coded(2, 2, true);
	if (change.includes("sequence marker"))
		samples[1] = Buffer.concat([samples[1], nal(Buffer.of(10))]);
	if (change === "stream marker") samples[1] = Buffer.concat([samples[1], nal(Buffer.of(11))]);
	if (change === "first non-IDR") samples[0] = coded(0, 0, false);
	if (change === "last stream marker")
		samples[95] = Buffer.concat([samples[95], nal(Buffer.of(11))]);
	if (change !== "IDR with chunks out of file order") return clipWithSamples(samples, { source });
	const { ftyp, moov } = fixtureLayout({
		source,
		sizes: samples.map((sample) => sample.length),
		chunkCounts: [2, 94],
	});
	const second = box("mdat", ...samples.slice(2));
	const first = box("mdat", ...samples.slice(0, 2));
	const offset = ftyp.length + moov.length + 8;
	const bytes = Buffer.concat([ftyp, moov, second, first]);
	return setField(
		setField(bytes, `${stbl}/stco`, 8, offset + second.length),
		`${stbl}/stco`,
		12,
		offset,
	);
}

test.each([
	["SPS", "active SPS changes within a coded video sequence"],
	["sequence marker", "coded video sequence must start with an IDR picture"],
	["first non-IDR", "coded video sequence must start with an IDR picture"],
	["stream marker", "access unit after end of stream"],
	["PPS", undefined],
	["IDR with chunks out of file order", undefined],
	["IDR after a sequence marker", undefined],
	["last stream marker", undefined],
] as const)("checks AVC sequence continuity with %s", (change, refusal) =>
	checkPreparation(sequenceClip(change), refusal),
);

function sei(type: number, data: Buffer) {
	return nal(escapeNal(6, Buffer.concat([Buffer.of(type, data.length), data, Buffer.of(0x80)])));
}

const isSei = (unit: Buffer, type: number) => unit[4] === 6 && unit[5] === type;
const recovery = sei(6, Buffer.of(0xc4));

test.each([
	["IDR without buffering", "missing SEI buffering period"],
	["later IDR without buffering", "missing SEI buffering period"],
	["recovery without buffering", "missing SEI buffering period"],
	["non-IDR with buffering", undefined],
	["recovery with buffering", undefined],
	["duplicate buffering in one NAL", "SEI buffering period order"],
	["duplicate buffering in separate NALs", "SEI buffering period order"],
	["late buffering", "SEI buffering period order"],
	["missing timing", "missing SEI picture timing"],
	["duplicate timing in one NAL", "duplicate SEI picture timing"],
	["duplicate timing in separate NALs", "duplicate SEI picture timing"],
] as const)("checks HRD SEI in both modes for %s", async (change, refusal) => {
	const source = await readFile(m1MultislicePath);
	const samples = fixtureSamples(source);
	const [buffering] = sampleNals(samples[0]);
	const nals = sampleNals(samples[2]);
	const timing = nals[0];
	if (!isSei(buffering, 0) || !isSei(timing, 1)) throw new Error("Missing fixture HRD messages.");
	switch (change) {
		case "IDR without buffering":
			samples[0] = samples[0].subarray(buffering.length);
			break;
		case "later IDR without buffering":
			nals.splice(0, nals.length, ...sampleNals(samples[0]).slice(1));
			break;
		case "recovery without buffering":
			nals.unshift(recovery);
			break;
		case "non-IDR with buffering":
			nals.unshift(buffering);
			break;
		case "recovery with buffering":
			nals.unshift(buffering, recovery);
			break;
		case "duplicate buffering in one NAL":
			nals.unshift(nal(Buffer.concat([buffering.subarray(4, -1), buffering.subarray(5)])));
			break;
		case "duplicate buffering in separate NALs":
			nals.unshift(buffering, buffering);
			break;
		case "late buffering":
			nals.splice(1, 0, buffering);
			break;
		case "missing timing":
			nals.shift();
			break;
		case "duplicate timing in one NAL":
			nals[0] = nal(Buffer.concat([timing.subarray(4, -1), timing.subarray(5)]));
			break;
		case "duplicate timing in separate NALs":
			nals.unshift(timing);
			break;
	}
	samples[2] = Buffer.concat(nals);
	await checkPreparation(clipWithSamples(samples, { source }), refusal);
});

test("picture structure alone signals picture timing on every access unit", async () => {
	const source = await readFile(m1MbaffPath);
	const samples = fixtureSamples(source);
	samples[2] = Buffer.concat(sampleNals(samples[2]).filter((unit) => !isSei(unit, 1)));
	await checkPreparation(clipWithSamples(samples, { source }), "missing SEI picture timing");
});

test.each([
	[recovery, undefined],
	[sei(0, Buffer.of(0xc0)), "unexpected SEI buffering period"],
	[sei(1, Buffer.alloc(0)), "unexpected SEI picture timing"],
] as const)("checks SEI %j without HRD or picture structure", async (message, refusal) => {
	const samples = fixtureSamples();
	samples[2] = Buffer.concat([message, samples[2]]);
	await checkPreparation(clipWithSamples(samples), refusal);
});

function hrd(widths: readonly number[]) {
	// One CPB schedule, zero scales, and the same bitrate and buffer size values.
	return `100000000${ue(9999)}${ue(9999)}0${widths.map((width) => width.toString(2).padStart(5, "0")).join("")}`;
}

test.each(["initial CPB", "CPB removal", "DPB output", "time offset", "equal", "VCL only"])(
	"checks NAL and VCL HRD widths for %s",
	async (field) => {
		const widths = [3, 3, 3, 0]; // Three 4-bit delay fields and no clock offset.
		const vclWidths = [...widths];
		const difference = ["initial CPB", "CPB removal", "DPB output", "time offset"].indexOf(field);
		if (difference >= 0) vclWidths[difference]++;
		const nalHrd = field === "VCL only" ? "0" : `1${hrd(widths)}`;
		const vui = `00000${nalHrd}1${hrd(vclWidths)}000`;
		const source = layout([sequence(0, vui)], ["68ce3c80"]);
		const delay = (width: number) => `${"1".padStart(width, "0")}${"0".repeat(width)}`;
		const schedules = `${field === "VCL only" ? "" : delay(4)}${delay(vclWidths[0] + 1)}`;
		const buffering = sei(0, bitBytes(`1${schedules}1`));
		const timing = sei(1, Buffer.of(0x00));
		const samples = Array.from({ length: 96 }, (_, i) =>
			Buffer.concat(i === 0 ? [buffering, timing, coded(i, 0)] : [timing, coded(i, 0)]),
		);
		await checkPreparation(
			clipWithSamples(samples, { source }),
			difference < 0 ? undefined : "NAL and VCL HRD delay widths differ",
		);
	},
);
