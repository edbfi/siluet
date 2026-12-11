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
	words,
} from "../../../../../tests/fixtures/video/m1-mp4";
import {
	box,
	payload,
	replaceBox,
	rewrite,
	setField,
} from "../../../../../tests/fixtures/video/mp4-boxes";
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
function sequence(
	id: number,
	vui = "",
	{ bypass = 0, order = ue(2), frames = true, direct = 1, profile = 100, flags = 0 } = {},
) {
	const format = profile === 100 ? `${ue(1)}11${bypass}0` : ""; // 4:2:0, 8-bit, no scaling lists
	const numbering = `${ue(0)}${order}${ue(1)}0`; // 4-bit frame_num, one reference
	const size = `${ue(53)}${ue(frames ? 29 : 14)}${frames ? "1" : "00"}${direct}1${ue(0)}${ue(5)}${ue(0)}${ue(0)}`; // 854 × 480 cropped
	const rbsp = bitBytes(`${ue(id)}${format}${numbering}${size}${vui ? `1${vui}` : "0"}1`);
	return escapeNal(0x67, Buffer.concat([Buffer.of(profile, flags, 40), rbsp]));
}

function layout(sequences: Buffer[], pictures: string[]) {
	const unit = (bytes: Buffer) => Buffer.concat([Buffer.of(0, bytes.length), bytes]);
	const config = Buffer.concat([
		Buffer.of(1, sequences[0][1], sequences[0][2], 40, 0xff, 0xe0 | sequences.length),
		...sequences.map(unit),
		Buffer.of(pictures.length),
		...pictures.map((picture) => unit(Buffer.from(picture, "hex"))),
	]);
	return rewrite(m1Clip(), avcC, () => config);
}

function coded(
	i: number,
	pps: number,
	idr = i === 0,
	{
		first = 0,
		type = 2,
		field = "",
		redundant = "",
		idrId = 0,
		marking = idr ? "00" : "",
		prediction = "",
	} = {},
) {
	const frame = idr ? "0000" : (i % 16).toString(2).padStart(4, "0");
	const id = idr ? ue(idrId) : "";
	// B direct prediction, then the reference override and list flags for P/B.
	const predictionBits = prediction || ["00", "1000", ""][type % 5];
	const bits = `${ue(first)}${ue(type)}${ue(pps)}${frame}${field}${id}${redundant}${predictionBits}${marking}1${ue(1)}10101`;
	return nal(escapeNal(idr ? 0x65 : marking ? 0x41 : 0x01, bitBytes(bits)));
}

test.each([
	["P list 0", 0, "0"],
	["B list 1", 1, "100"],
] as const)(
	"a signalled %s needs a modification before its terminator",
	async (_, type, prefix) => {
		const source = layout([sequence(0)], ["68ce3c80"]);
		const samples = Array.from({ length: 96 }, (_, i) => coded(i, 0));
		for (const modification of ["", ue(0) + ue(0)]) {
			samples[1] = coded(1, 0, false, { type, prediction: prefix + "1" + modification + ue(3) });
			await checkPreparation(
				clipWithSamples(samples, { source }),
				modification ? undefined : "slice reference list modification",
			);
		}
	},
);

function sequenceClip(change: string) {
	// PPS IDs 0 and 1 select SPS 0. PPS ID 2 selects SPS 1.
	let source = layout([sequence(0), sequence(1)], ["68ce3c80", "68538f20", "6868e3c8"]);
	const nextPps = change === "PPS" ? 1 : change === "SPS" || change.startsWith("IDR") ? 2 : 0;
	const samples = Array.from({ length: 96 }, (_, i) => coded(i, i < 2 ? 0 : nextPps));
	if (change.startsWith("IDR")) samples[2] = coded(2, 2, true);
	if (change.includes("sequence marker"))
		samples[1] = Buffer.concat([samples[1], nal(Buffer.of(10))]);
	if (change === "stream marker") samples[1] = Buffer.concat([samples[1], nal(Buffer.of(11))]);
	if (change === "first non-IDR") samples[0] = coded(0, 0, false);
	if (change === "last stream marker")
		samples[95] = Buffer.concat([samples[95], nal(Buffer.of(11))]);
	if (!change.endsWith("chunks out of file order")) return clipWithSamples(samples, { source });
	const sync = change.includes("wrong index") ? 2 : 3;
	source = rewrite(source, `${stbl}/stss`, () => words(0, 2, 1, sync));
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
	["IDR with wrong index and chunks out of file order", "sync sample must contain an IDR picture"],
	["IDR after a sequence marker", undefined],
	["last stream marker", undefined],
] as const)("checks AVC sequence continuity with %s", (change, refusal) =>
	checkPreparation(sequenceClip(change), refusal),
);

test.each([0, 1])("checks consecutive IDR pictures with idr_pic_id 0 and %i", (idrId) => {
	const source = layout([sequence(0)], ["68ce3c80", "68538f20"]);
	const samples = Array.from({ length: 96 }, (_, i) => coded(i, 0));
	// A PPS change distinguishes the pictures but cannot replace the IDR identity change.
	samples[1] = coded(1, 1, true, { idrId });
	return checkPreparation(
		clipWithSamples(samples, { source }),
		idrId === 0 ? "adjacent IDR pictures repeat an IDR picture ID" : undefined,
	);
});

function sei(type: number, data: Buffer) {
	return nal(escapeNal(6, Buffer.concat([Buffer.of(type, data.length), data, Buffer.of(0x80)])));
}

test.each([
	[null, "sync sample must contain an IDR picture"],
	[[1, 2], "sync sample must contain an IDR picture"],
	[[1], undefined],
	[[], undefined],
] as const)(
	"checks explicit and inferred AVC sync samples for stss entries %j",
	(entries, refusal) =>
		checkPreparation(
			replaceBox(
				m1Clip(),
				`${stbl}/stss`,
				entries && box("stss", words(0, entries.length, ...entries)),
			),
			refusal,
		),
);

test.each([
	[0, 2, 7, undefined], // I only, including the all-I slice_type alias.
	[0, 2, 0, "access unit delimiter primary picture type"],
	[1, 2, 0, undefined],
	[1, 0, 1, "access unit delimiter primary picture type"],
	[2, 0, 1, undefined],
	[3, 2, 2, "access unit delimiter primary picture type"],
	[4, 2, 2, "access unit delimiter primary picture type"],
	[5, 2, 2, undefined],
	[5, 2, 0, "access unit delimiter primary picture type"],
	[6, 2, 0, undefined],
	[6, 2, 1, "access unit delimiter primary picture type"],
	[7, 1, 6, undefined],
] as const)("checks AUD %i with slice_type %i followed by %i", (aud, first, second, refusal) => {
	const source = layout([sequence(0)], ["68ce3c80"]);
	const samples = Array.from({ length: 96 }, (_, i) => coded(i, 0));
	samples[2] = Buffer.concat([
		nal(Buffer.of(9, (aud << 5) | 0x10)),
		coded(2, 0, false, { type: first }),
		coded(2, 0, false, { first: 1, type: second }),
	]);
	return checkPreparation(clipWithSamples(samples, { source }), refusal);
});

const redundantPps = "68ce3d80"; // redundant_pic_cnt_present_flag

test("an I-only AUD leaves a redundant P slice outside its declaration", () => {
	const source = layout([sequence(0, "", { profile: 66 })], [redundantPps]);
	const samples = Array.from({ length: 96 }, (_, i) => coded(i, 0, i === 0, { redundant: ue(0) }));
	samples[2] = Buffer.concat([
		nal(Buffer.of(9, 0x10)),
		samples[2],
		coded(2, 0, false, { type: 0, redundant: ue(1) }),
	]);
	return checkPreparation(clipWithSamples(samples, { source }));
});

test.each([
	[0, 1, 1, undefined],
	[0, 0, 2, undefined],
	[1, 1, 1, "High SPS transform bypass"],
	[0, 2, 1, "VUI reorder frames exceed decoded frame buffering"],
	[0, 0, 0, "VUI decoded frame buffering below SPS references"],
] as const)(
	"checks High transform bypass %i, reorder frames %i and buffering %i",
	(bypass, reorder, buffer, refusal) => {
		const vui = `0000000011${"1".repeat(4)}${ue(reorder)}${ue(buffer)}`;
		const source = layout([sequence(0, vui, { bypass })], ["68ce3c80"]);
		const samples = Array.from({ length: 96 }, (_, i) => coded(i, 0));
		return checkPreparation(clipWithSamples(samples, { source }), refusal);
	},
);

test.each([
	[100, 0, 0, "SPS field coding requires direct 8x8 inference"],
	[100, 0, 1, undefined],
	[100, 0x04, 1, undefined],
	[77, 0x04, 1, undefined],
	[100, 0x0c, 1, "SPS profile requires frame-only coding"],
] as const)(
	"checks interlaced profile %i, constraints %i and direct inference %i",
	(profile, flags, direct, refusal) => {
		const source = layout(
			[sequence(0, "", { frames: false, direct, profile, flags })],
			["68ce3c80"],
		);
		const samples = Array.from({ length: 96 }, (_, i) =>
			coded(i, 0, i === 0, { field: "0", type: i === 0 ? 2 : 0 }),
		);
		return checkPreparation(clipWithSamples(samples, { source }), refusal);
	},
);

test.each([
	["identical IDR", undefined],
	["different IDR identity", "sample redundant picture order or identity"],
	["different IDR marking", "redundant picture reference marking differs from IDR"],
	["non-IDR reset", undefined],
	["non-IDR reset after clearing long-term indices", undefined],
	["non-IDR reset followed by an unused long-term maximum", undefined],
	["non-IDR long-term reset", undefined],
	[
		"non-IDR with incorrect long-term index",
		"redundant picture reference marking differs from IDR",
	],
	["non-IDR without reset", "redundant picture reference marking differs from IDR"],
] as const)("checks an IDR primary picture with %s redundancy", (change, refusal) => {
	const source = layout([sequence(0, "", { profile: 66 })], [redundantPps]);
	const longTerm =
		change === "non-IDR long-term reset" || change === "non-IDR with incorrect long-term index";
	const samples = Array.from({ length: 96 }, (_, i) =>
		coded(i, 0, i === 0, { redundant: ue(0), marking: i === 0 ? `0${Number(longTerm)}` : "" }),
	);
	let marking = "00";
	if (change === "different IDR marking") marking = "01";
	if (change === "non-IDR reset") marking = `1${ue(5)}1`;
	if (change === "non-IDR reset after clearing long-term indices")
		marking = `1${ue(4)}${ue(0)}${ue(5)}1`;
	if (change === "non-IDR reset followed by an unused long-term maximum")
		marking = `1${ue(5)}${ue(4)}${ue(1)}1`;
	if (change === "non-IDR without reset") marking = "0";
	if (longTerm) {
		const index = Number(change === "non-IDR with incorrect long-term index");
		marking = `1${ue(5)}${ue(4)}${ue(1)}${ue(6)}${ue(index)}1`;
	}
	const alternate = coded(1, 0, !change.startsWith("non-IDR"), {
		idrId: change === "different IDR identity" ? 1 : 0,
		redundant: ue(1),
		marking,
	});
	// AUD promises I slices for the primary picture. The redundancy is separate.
	samples[0] = Buffer.concat([nal(Buffer.of(9, 0x10)), samples[0], alternate]);
	return checkPreparation(clipWithSamples(samples, { source }), refusal);
});

function pictureTiming(picStruct: number) {
	const clocks = [1, 1, 1, 2, 2, 3, 3, 2, 3][picStruct];
	return sei(1, bitBytes(`${picStruct.toString(2).padStart(4, "0")}${"0".repeat(clocks)}1`));
}

test.each([
	[0, 1, "SEI picture structure differs from coded picture"],
	[1, 2, "SEI picture structure differs from coded picture"],
	[2, 1, "SEI picture structure differs from coded picture"],
	[1, 3, "SEI picture structure differs from coded picture"],
	[1, 1, undefined],
	[2, 2, undefined],
] as const)(
	"checks SEI picture structure %i-coded picture with pic_struct %i",
	async (field, picStruct, refusal) => {
		const source = await readFile(m1MbaffPath);
		const samples = fixtureSamples(source);
		// The two synthetic field headers match the MBAFF fixture's SPS and PPS.
		const picture = field
			? [nal(Buffer.from(field === 1 ? "41888c203bff4080" : "41888e203bff4080", "hex"))]
			: sampleNals(samples[1]).filter((unit) => !isSei(unit, 1));
		samples[1] = Buffer.concat([pictureTiming(picStruct), ...picture]);
		await checkPreparation(clipWithSamples(samples, { source }), refusal);
	},
);

test("refuses a top-first SEI for a bottom-first MBAFF frame", async () => {
	const source = await readFile(m1MbaffPath);
	const samples = fixtureSamples(source);
	const units = sampleNals(samples[0]).map((unit) => (isSei(unit, 1) ? pictureTiming(3) : unit));
	samples[0] = Buffer.concat(units);
	await checkPreparation(
		clipWithSamples(samples, { source }),
		"SEI picture structure differs from field order",
	);
});

// Table D-1 gives the expected outcomes for bottom POC minus top POC of −1, 0 and 1.
test.each([
	[0, 0, [false, true, false]],
	[0, 3, [false, true, true]],
	[0, 4, [true, true, false]],
	[0, 5, [false, true, true]],
	[0, 6, [true, true, false]],
	[1, 7, [false, true, false]],
	[1, 8, [false, true, false]],
	[0, 7, [false, false, false]],
	[0, 8, [false, false, false]],
] as const)(
	"checks fixed frame rate %i and pic_struct %i for all field orders",
	async (fixed, picStruct, admits) => {
		const vui = `00001${"1".padStart(32, "0")}${"110000".padStart(32, "0")}${fixed}0010`;
		for (const [index, difference] of ([-1, 0, 1] as const).entries()) {
			// POC type 1, inferred zero deltas and offset_for_top_to_bottom_field ±1 or 0.
			const order = `${ue(1)}11${ue(difference > 0 ? 1 : difference < 0 ? 2 : 0)}1`;
			const source = layout([sequence(0, vui, { order })], ["68ce3c80"]);
			const samples = Array.from({ length: 96 }, (_, i) =>
				Buffer.concat([
					pictureTiming(i === 95 ? picStruct : difference < 0 ? 4 : difference > 0 ? 3 : 0),
					coded(i, 0),
				]),
			);
			const refusal =
				!fixed && picStruct >= 7
					? "SEI frame repetition requires a fixed frame rate"
					: "SEI picture structure differs from field order";
			await checkPreparation(
				clipWithSamples(samples, { source }),
				admits[index] ? undefined : refusal,
			);
		}
	},
);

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
