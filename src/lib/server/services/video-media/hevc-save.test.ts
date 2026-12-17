import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	addC2PrefixSei,
	c2Configuration,
	c2Entry,
	c2Hevc,
	c2OpenGop,
	c2Radl,
	c2SampleTable,
	changeC2Arrays,
	changeFirstC2Sample,
	prefixSei,
	writeC2BoundClip,
} from "../../../../../tests/fixtures/video/c2-hevc";
import {
	appendChild,
	box,
	h264Aac,
	locate,
	payload,
	replaceBox,
	retimeClip,
	rewrite,
	setField,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import { TruncatedVideoError, UnsupportedVideoError } from "./errors";
import { hevcRbsp } from "./hevc-nal";
import { movieByteLimit, saveProfile, videoByteLimit } from "./limits";
import { verifyVideoFile } from "./verify-video";

const directory = await mkdtemp(join(tmpdir(), "siluet-hevc-"));
afterAll(() => rm(directory, { recursive: true, force: true }));

async function verify(bytes: Buffer, colour?: "bt709" | "hlg", seconds = 30) {
	const path = join(directory, crypto.randomUUID());
	await writeFile(path, bytes);
	return verifyVideoFile(path, saveProfile(seconds, undefined, colour));
}

/** Replace bits by RBSP position, then restore byte alignment and emulation prevention. */
function changeParameterBits(bytes: Buffer, index: 0 | 1, edit: (bits: string) => string) {
	return changeC2Arrays(bytes, (_header, arrays) => {
		const original = arrays[index];
		const bits = Array.from(hevcRbsp(original.subarray(7)), (byte) =>
			byte.toString(2).padStart(8, "0"),
		)
			.join("")
			.replace(/0+$/, "");
		const edited = edit(bits);
		const padded = edited.padEnd(Math.ceil(edited.length / 8) * 8, "0");
		const serialized = [...original.subarray(0, 7)];
		let zeros = 0;
		for (let at = 0; at < padded.length; at += 8) {
			const byte = Number.parseInt(padded.slice(at, at + 8), 2);
			if (zeros === 2 && byte <= 3) {
				serialized.push(3);
				zeros = 0;
			}
			serialized.push(byte);
			zeros = byte === 0 ? zeros + 1 : 0;
		}
		const array = Buffer.from(serialized);
		array.writeUInt16BE(array.length - 5, 3);
		arrays[index] = array;
		return arrays;
	});
}

test("C2 verifies playable untiled Main 10 BT.709 with three arrays and either SEI boundary", async () => {
	const original = c2Hevc();
	for (const bytes of [
		original,
		addC2PrefixSei(original, prefixSei(16, true)),
		addC2PrefixSei(original),
	]) {
		expect(await verify(bytes, "bt709")).toMatchObject({
			width: 1920,
			height: 1080,
			duration: 4,
			codec: "hevc-main10",
			colour: "bt709",
		});
	}
});

test("HLG passes only with the matching synthetic allowance and three arrays", async () => {
	const hlg = c2Hevc("hlg");
	expect(await verify(hlg, "hlg")).toMatchObject({ codec: "hevc-main10", colour: "hlg" });
	await expect(verify(addC2PrefixSei(hlg), "hlg")).rejects.toThrow("HEVC configuration SEI colour");
	await expect(verify(hlg, "bt709")).rejects.toThrow("HEVC colour");
	await expect(verify(hlg)).rejects.toThrow(UnsupportedVideoError);
});

test("C2 requires the HEVC video track to be enabled and in the movie", async () => {
	const bytes = c2Hevc();
	for (const flags of [0, 1, 2]) {
		const hidden = setField(bytes, "moov/trak/tkhd", 0, flags);
		await expect(verify(hidden, "bt709")).rejects.toThrow("HEVC video track flags");
	}
});

test("C2 accepts square pixel spacing and rejects a conflicting or malformed pasp", async () => {
	const bytes = c2Hevc();
	const withSpacing = (horizontal: number, vertical: number) => {
		const spacing = Buffer.alloc(8);
		spacing.writeUInt32BE(horizontal);
		spacing.writeUInt32BE(vertical, 4);
		return rewrite(bytes, `${c2Entry}/pasp`, () => spacing);
	};
	await expect(verify(withSpacing(2, 2), "bt709")).resolves.toMatchObject({ width: 1920 });
	await expect(verify(withSpacing(2, 1), "bt709")).rejects.toThrow("HEVC MP4 pixel aspect ratio");
	for (const fixture of [
		withSpacing(0, 0),
		rewrite(bytes, `${c2Entry}/pasp`, (data) => data.subarray(0, 7)),
	]) {
		await expect(verify(fixture, "bt709")).rejects.toThrow("pasp layout");
	}
});

test("C2 validates the optional bitrate box layout", async () => {
	const bytes = c2Hevc();
	const bitrate = `${c2Entry}/btrt`;
	await expect(verify(replaceBox(bytes, bitrate, null), "bt709")).resolves.toMatchObject({
		codec: "hevc-main10",
	});
	for (const length of [11, 13]) {
		await expect(
			verify(
				rewrite(bytes, bitrate, () => Buffer.alloc(length)),
				"bt709",
			),
		).rejects.toThrow("btrt layout");
	}
});

test("C2 checks SPS VUI sample aspect ratio without requiring an explicit declaration", async () => {
	// aspect_ratio_info_present_flag and aspect_ratio_idc in the authored SPS, without its NAL header.
	const withAspect = (aspect: string) =>
		changeParameterBits(c2Hevc(), 1, (bits) => bits.slice(0, 207) + aspect + bits.slice(216));
	const extended = (width: number, height: number) =>
		`111111111${[width, height].map((value) => value.toString(2).padStart(16, "0")).join("")}`;
	for (const aspect of ["0", "100000000", extended(1, 1)]) {
		const bytes = replaceBox(withAspect(aspect), `${c2Entry}/pasp`, null);
		await expect(verify(bytes, "bt709")).resolves.toMatchObject({ width: 1920 });
	}
	for (const aspect of ["100010000", extended(2, 1)]) {
		await expect(verify(withAspect(aspect), "bt709")).rejects.toThrow("HEVC VUI aspect ratio");
	}
});

test("C2 requires an unchanged presentation in the movie and track headers", async () => {
	const bytes = c2Hevc();
	const track = "moov/trak/tkhd";
	const rotated = rewrite(bytes, track, (data) => {
		data.writeInt32BE(0, 40);
		data.writeInt32BE(0x10000, 44);
		data.writeInt32BE(-0x10000, 52);
		data.writeInt32BE(0, 56);
		return data;
	});
	await expect(verify(rotated, "bt709")).rejects.toThrow("HEVC tkhd display matrix");
	await expect(verify(setField(bytes, "moov/mvhd", 36, 0x20000), "bt709")).rejects.toThrow(
		"HEVC mvhd display matrix",
	);
	await expect(verify(setField(bytes, track, 76, 1440 * 0x10000), "bt709")).rejects.toThrow(
		"HEVC track display size",
	);
	const ratioOnly = setField(bytes, track, 0, 0xb);
	const ratio = (width: number) =>
		setField(setField(ratioOnly, track, 76, width * 0x10000), track, 80, 9 * 0x10000);
	await expect(verify(ratio(16), "bt709")).resolves.toMatchObject({ width: 1920 });
	await expect(verify(ratio(12), "bt709")).rejects.toThrow("HEVC track display size");
});

test("C2 checks optional sample dependency declarations against the coded pictures", async () => {
	const bytes = c2Hevc();
	const withDependencies = (first: number, second: number) =>
		rewrite(bytes, `${c2SampleTable}/sdtp`, (flags) => {
			flags.set([first, second], 4);
			return flags;
		});
	await expect(verify(withDependencies(0x20, 0x10), "bt709")).resolves.toMatchObject({
		codec: "hevc-main10",
	});
	await expect(verify(withDependencies(0x10, 0), "bt709")).rejects.toThrow(
		"HEVC sample dependency",
	);
	await expect(verify(withDependencies(0, 0x20), "bt709")).rejects.toThrow(
		"HEVC sample dependency",
	);
	await expect(verify(withDependencies(0x60, 0), "bt709")).rejects.toThrow("HEVC sample leading");
});

test("C2 refuses independence for leading pictures, including intra-only RADL", async () => {
	const bytes = c2Radl();
	// Samples 24 and 25 are both RADL. Only sample 25 has two I slices.
	await expect(verify(bytes, "bt709")).resolves.toMatchObject({ duration: 2 });
	const misleading = rewrite(bytes, `${c2SampleTable}/sdtp`, (data) => {
		data[4 + 24] = 0xe0; // is_leading = 3, sample_depends_on = 2.
		return data;
	});
	await expect(verify(misleading, "bt709")).rejects.toThrow("HEVC sample dependency");
});

test("C2 refuses repeated pictures, reordered slices, in-band configuration and wrong sync flags", async () => {
	const bytes = c2Hevc();
	for (const [mutate, reason] of [
		[(nals: Buffer[]) => [nals[0], nals[0]], "HEVC first slice"],
		[(nals: Buffer[]) => nals.reverse(), "HEVC first slice"],
		[(nals: Buffer[]) => [Buffer.from([64, 1, 0x80]), ...nals], "HEVC unsupported NAL type"],
	] as const) {
		await expect(verify(changeFirstC2Sample(bytes, mutate), "bt709")).rejects.toThrow(reason);
	}
	await expect(verify(replaceBox(bytes, `${c2SampleTable}/stss`, null), "bt709")).rejects.toThrow(
		"HEVC sync sample",
	);
});

function withIdrOnlySync(bytes: Buffer) {
	const keepIdrSync = Buffer.alloc(12);
	keepIdrSync.writeUInt32BE(1, 4);
	keepIdrSync.writeUInt32BE(1, 8);
	return replaceBox(bytes, `${c2SampleTable}/stss`, box("stss", keepIdrSync));
}

test("C2 recognizes CRA with associated RASL as an access point without sync status", async () => {
	const bytes = c2OpenGop();
	await expect(verify(bytes, "bt709")).rejects.toThrow(
		"sync sample disagrees with leading pictures",
	);
	const corrected = withIdrOnlySync(bytes);
	await expect(verify(corrected, "bt709")).resolves.toMatchObject({ duration: 4 });
	const withRaslDeclaration = (leading: number) =>
		rewrite(corrected, `${c2SampleTable}/sdtp`, (flags) => {
			// Sample 23 is the first RASL picture after the CRA in sample 22.
			const at = 4 + 22;
			flags[at] = (leading << 6) | (flags[at] & 0x3f);
			return flags;
		});
	await expect(verify(withRaslDeclaration(1), "bt709")).resolves.toMatchObject({ duration: 4 });
	await expect(verify(withRaslDeclaration(3), "bt709")).rejects.toThrow("HEVC sample leading");
});

test.each([
	["CRA", 21],
	["BLA", 16],
] as const)("C2 refuses %s slices that mark a prior reference as used", async (_label, type) => {
	const usesPrior = withIdrOnlySync(c2OpenGop());
	const [mdat] = locate(usesPrior, "mdat");
	const sizes = payload(usesPrior, `${c2SampleTable}/stsz`);
	let at = mdat.start + mdat.header;
	// In the authored open GOP, sample 22 has two CRA slices with four unused references each.
	for (let i = 0; i < 21; i++) at += sizes.readUInt32BE(12 + i * 4);
	for (const bit of [42, 53]) {
		const size = usesPrior.readUInt32BE(at);
		const nal = usesPrior.subarray(at + 4, at + 4 + size);
		expect(nal[0] >> 1).toBe(21);
		nal[0] = type << 1;
		nal[bit >> 3] |= 0x80 >> (bit % 8); // used_by_curr_pic_s0_flag[0], before any escapes.
		at += 4 + size;
	}
	await expect(verify(usesPrior, "bt709")).rejects.toThrow("HEVC CRA or BLA uses references");
});

test("C2 validates the slice PPS, address and alignment before skipping coded data", async () => {
	const bytes = c2Hevc();
	const sample = (edit: (first: Buffer, second: Buffer) => Buffer[]) =>
		changeFirstC2Sample(bytes, ([first, second]) => edit(Buffer.from(first), Buffer.from(second)));
	const wrongPps = sample((first, second) => {
		first[2] ^= 0x20;
		return [first, second];
	});
	const addressOutsidePicture = sample((first, second) => {
		second[2] |= 0x1f;
		second[3] |= 0xfc;
		return [first, second];
	});
	const wrongIrapHeader = sample((first, second) => {
		second[2] ^= 0x40; // no_output_of_prior_pics_flag differs from the first slice.
		return [first, second];
	});
	const noSliceData = sample((first, second) => [first.subarray(0, 3), second]);
	const largePayload = sample((first, second) => [
		Buffer.concat([first, Buffer.alloc(512 * 1024)]),
		second,
	]);
	await expect(verify(wrongPps, "bt709")).rejects.toThrow("slice references a different PPS");
	await expect(verify(addressOutsidePicture, "bt709")).rejects.toThrow("slice segment address");
	await expect(verify(wrongIrapHeader, "bt709")).rejects.toThrow("slice picture identity");
	await expect(verify(noSliceData, "bt709")).rejects.toThrow("slice header ends early");
	await expect(verify(largePayload, "bt709")).resolves.toMatchObject({ duration: 4 });
});

test("the configuration SEI honours separate RBSP and encoded-NAL ceilings", async () => {
	const bytes = c2Hevc();
	for (const nal of [prefixSei(255, true), prefixSei(2236, true), prefixSei(2237)]) {
		await expect(verify(addC2PrefixSei(bytes, nal), "bt709")).resolves.toMatchObject({
			duration: 4,
		});
	}
	expect(prefixSei(2237)).toHaveLength(2250);
	expect(prefixSei(2237, true)).toHaveLength(2251);
	for (const nal of [prefixSei(2237, true), prefixSei(2238)])
		await expect(verify(addC2PrefixSei(bytes, nal), "bt709")).rejects.toThrow(
			"HEVC configuration NAL size",
		);
});

test.each([
	["short UUID", () => prefixSei(15), "payload size"],
	["other message type", () => Buffer.from([78, 1, 6, 1, 0x55, 0x80]), "payload type"],
	[
		"additional message",
		() => Buffer.concat([prefixSei(16).subarray(0, -1), prefixSei(16).subarray(2)]),
		"trailing bits",
	],
	[
		"unfinished extended size",
		() => Buffer.from([78, 1, 5, 255, 255, 0x80]),
		"incomplete SEI field",
	],
	[
		"size overrun",
		() => Buffer.from([78, 1, 5, 17, ...Array(16).fill(0x55), 0x80]),
		"overruns RBSP",
	],
	[
		"wrong trailing byte",
		() => Buffer.concat([prefixSei(16).subarray(0, -1), Buffer.from([0x40])]),
		"trailing bits",
	],
	["missing trailing byte", () => prefixSei(16).subarray(0, -1), "overruns RBSP"],
	[
		"surplus trailing byte",
		() => Buffer.concat([prefixSei(16), Buffer.from([0])]),
		"trailing bits",
	],
	[
		"missing escape",
		() => Buffer.from([78, 1, 5, 16, 0, 0, 1, ...Array(13).fill(0x55), 0x80]),
		"missing emulation prevention",
	],
	[
		"invalid escape",
		() => Buffer.from([78, 1, 5, 16, 0, 0, 3, 4, ...Array(13).fill(0x55), 0x80]),
		"invalid emulation prevention",
	],
	[
		"terminal escape",
		() => Buffer.from([78, 1, 5, 16, ...Array(14).fill(0x55), 0, 0, 3]),
		"invalid emulation prevention",
	],
] as const)("configuration SEI refuses %s", async (_label, nal, detail) => {
	await expect(verify(addC2PrefixSei(c2Hevc(), nal()), "bt709")).rejects.toThrow(detail);
});

test.each([
	["duplicate PPS array", 0, 0xa2, "array order"],
	["reserved bit", 0, 0x67, "array order"],
	["complete SEI array", 0, 0xa7, "array order"],
	["suffix SEI array", 0, 40, "array order"],
	["two SEI NALs", 2, 2, "array order"],
	["no SEI NALs", 2, 0, "array order"],
	["NAL overrun", 3, 1, "configuration NAL size"],
	["wrong NAL type", 5, 80, "configuration NAL type"],
	["forbidden bit", 5, 206, "NAL header or layer"],
	["layer ID", 6, 9, "NAL header or layer"],
	["zero temporal plus one", 6, 0, "NAL temporal ID"],
	["wrong temporal plus one", 6, 2, "NAL temporal ID"],
] as const)("configuration array refuses %s", async (_label, offset, value, detail) => {
	const bytes = changeC2Arrays(addC2PrefixSei(c2Hevc(), prefixSei(16)), (_header, arrays) => {
		arrays[3][offset] = value;
		return arrays;
	});
	await expect(verify(bytes, "bt709")).rejects.toThrow(detail);
});

test("HEVC refuses swapped, missing, overlong and incompletely consumed configuration arrays", async () => {
	const original = c2Hevc();
	const cases: [Buffer, string][] = [
		[changeC2Arrays(original, (_header, [vps, sps, pps]) => [sps, vps, pps]), "array order"],
		[
			changeC2Arrays(original, (header, arrays) => {
				header[22] = 2;
				return arrays.slice(0, 2);
			}),
			"array count",
		],
		[
			changeC2Arrays(original, (header, arrays) => {
				header[22] = 5;
				return arrays;
			}),
			"array count",
		],
		[
			changeC2Arrays(original, (_header, [vps, ...rest]) => {
				const next = Buffer.concat([vps, Buffer.alloc(4097 - vps.length + 5)]);
				next.writeUInt16BE(4097, 3);
				return [next, ...rest];
			}),
			"configuration NAL size",
		],
		[
			rewrite(original, c2Configuration, (data) => Buffer.concat([data, Buffer.alloc(1)])),
			"surplus configuration",
		],
		[
			rewrite(original, c2Configuration, (data) =>
				Buffer.concat([data, Buffer.alloc(16 * 1024 + 1 - data.length)]),
			),
			"configuration size",
		],
	];
	for (const [bytes, reason] of cases) await expect(verify(bytes, "bt709")).rejects.toThrow(reason);
});

test("HEVC requires its exact crop, explicit matching colour, depth, tier and config", async () => {
	const bytes = c2Hevc();
	const colr = `${c2Entry}/colr`;
	const cases: [Buffer, string][] = [
		[setField(bytes, c2Entry, 24, 1918, 2), "picture size"],
		[setField(setField(bytes, c2Entry, 24, 1080, 2), c2Entry, 26, 1920, 2), "picture size"],
		[replaceBox(bytes, colr, null), "one colr"],
		[appendChild(bytes, c2Entry, box("colr", payload(bytes, colr))), "one colr"],
		[appendChild(bytes, c2Entry, box("mdcv", Buffer.alloc(24))), "mdcv is not allowed"],
		[
			rewrite(bytes, colr, (data) => {
				data[10] = 0x80;
				return data;
			}),
			"colour in nclx",
		],
		[
			rewrite(bytes, colr, (data) => {
				data[10] = 1;
				return data;
			}),
			"colour in nclx",
		],
		[
			rewrite(bytes, colr, (data) => {
				data.write("prof");
				return data;
			}),
			"colour in nclx",
		],
		[rewrite(bytes, colr, () => payload(c2Hevc("hlg"), colr)), "colour in SPS VUI"],
		[replaceBox(bytes, c2Configuration, null), "one hvcC"],
		[appendChild(bytes, c2Entry, box("hvcC", payload(bytes, c2Configuration))), "one hvcC"],
	];
	for (const [offset, value, detail] of [
		[0, 0, "version 1"],
		[1, 1, "Main 10"],
		[1, 0x22, "Main tier"],
		[12, 150, "disagrees with parameter sets"],
		[16, 0xfe, "chroma"],
		[17, 0xf8, "depth"],
		[18, 0xf8, "depth"],
		[21, 0x0e, "NAL length width"],
		[21, 0x17, "disagrees with parameter sets"],
	] as const) {
		cases.push([
			rewrite(bytes, c2Configuration, (data) => {
				data[offset] = value;
				return data;
			}),
			detail,
		]);
	}
	for (const [fixture, reason] of cases) {
		// The HLG container colour over the BT.709 SPS tests the SPS check specifically.
		const colour = reason === "colour in SPS VUI" ? "hlg" : "bt709";
		await expect(verify(fixture, colour)).rejects.toThrow(reason);
	}
});

test("HEVC validates parameter references, tiling, framing and declared profile", async () => {
	const original = c2Hevc();
	// Bit positions include the NAL header and refer to the unescaped authored PPS.
	for (const [index, offset, mask, detail] of [
		[0, 0, 0x80, "NAL header"],
		[0, 2, 0x10, "SPS references a different VPS"],
		[1, 2, 0x10, "SPS references a different VPS"],
		[0, 7, 0x80, "Main 10 compatibility"],
		[1, 4, 0x10, "Main 10 compatibility"],
		[2, 2, 0x40, "PPS references a different SPS"],
		[2, 4, 0x02, "tiled pictures"],
	] as const) {
		const damaged = changeC2Arrays(original, (_header, arrays) => {
			arrays[index][5 + offset] ^= mask;
			return arrays;
		});
		await expect(verify(damaged, "bt709")).rejects.toThrow(detail);
	}
	const missingProfileFlag = changeParameterBits(
		original,
		1,
		(bits) => `${bits.slice(0, 18)}0${bits.slice(19)}`,
	);
	await expect(verify(missingProfileFlag, "bt709")).rejects.toThrow("Main 10 compatibility");
	const surplusPps = changeC2Arrays(original, (_header, [vps, sps, pps]) => {
		const surplus = Buffer.concat([pps, Buffer.from([1])]);
		surplus.writeUInt16BE(surplus.length - 5, 3);
		return [vps, sps, surplus];
	});
	await expect(verify(surplusPps, "bt709")).rejects.toThrow("surplus RBSP");
});

type Ordering = [bufferMinusOne: number, reordered: number, latencyPlusOne: number];

function withSublayerOrdering(vps: Ordering[], sps: Ordering[], spsLayers = 2) {
	const ue = (value: number) => {
		const binary = (value + 1).toString(2);
		return "0".repeat(binary.length - 1) + binary;
	};
	const changeOrdering = (bytes: Buffer, index: 0 | 1, layers: number, ordering: Ordering[]) =>
		changeParameterBits(bytes, index, (bits) => {
			// RBSP positions in c2-main10-bt709 before inserting the additional PTL flags.
			const [countAt, ptlEnd, orderingAt] = index === 0 ? [12, 128, 128] : [4, 104, 170];
			const encoded = (ordering.length === 1 ? "0" : "1") + ordering.flat().map(ue).join("");
			const ptlFlags = layers === 2 ? "0".repeat(16) : "";
			return (
				bits.slice(0, countAt) +
				(layers === 2 ? "001" : "000") +
				bits.slice(countAt + 3, ptlEnd) +
				ptlFlags +
				bits.slice(ptlEnd, orderingAt) +
				encoded +
				bits.slice(orderingAt + 14)
			);
		});
	const withVps = changeOrdering(c2Hevc(), 0, 2, vps);
	const withSps = changeOrdering(withVps, 1, spsLayers, sps);
	return rewrite(withSps, c2Configuration, (data) => {
		data[21] = (data[21] & ~0x38) | (spsLayers << 3);
		return data;
	});
}

test("C2 accepts unspecified temporal scalability and nesting in hvcC", async () => {
	const fixture = rewrite(c2Hevc(), c2Configuration, (data) => {
		data[21] &= ~0x3c;
		return data;
	});
	await expect(verify(fixture, "bt709")).resolves.toMatchObject({ codec: "hevc-main10" });
});

test("C2 bounds slice references by the current temporal sublayer", async () => {
	const bytes = withSublayerOrdering(
		[[5, 3, 0]],
		[
			[1, 1, 0],
			[5, 2, 0],
		],
	);
	await expect(verify(bytes, "bt709")).rejects.toThrow("reference picture count");
});

test("C2 compares inferred and explicit VPS/SPS ordering limits at every temporal sublayer", async () => {
	for (const fixture of [
		withSublayerOrdering(
			[[5, 3, 0]],
			[
				[4, 2, 5],
				[5, 2, 4],
			],
		),
		withSublayerOrdering(
			[
				[4, 2, 5],
				[5, 3, 4],
			],
			[[4, 2, 4]],
		),
		withSublayerOrdering(
			[
				[4, 2, 4],
				[5, 3, 0],
			],
			[[4, 2, 4]],
			1,
		),
		withSublayerOrdering([[5, 3, 0xffff_fffe]], [[4, 2, 0xffff_fffe]]),
	]) {
		await expect(verify(fixture, "bt709")).resolves.toMatchObject({ codec: "hevc-main10" });
	}
	for (const [fixture, field] of [
		[
			withSublayerOrdering(
				[
					[3, 2, 4],
					[5, 2, 4],
				],
				[[4, 2, 4]],
			),
			"decoded picture buffer",
		],
		[
			withSublayerOrdering(
				[
					[3, 2, 4],
					[5, 2, 4],
				],
				[[4, 2, 4]],
				1,
			),
			"decoded picture buffer",
		],
		[
			withSublayerOrdering(
				[[5, 1, 4]],
				[
					[4, 1, 4],
					[4, 2, 4],
				],
			),
			"reordered picture count",
		],
		[
			withSublayerOrdering(
				[
					[4, 1, 4],
					[4, 2, 4],
				],
				[[4, 2, 4]],
			),
			"reordered picture count",
		],
		[
			withSublayerOrdering(
				[
					[4, 2, 4],
					[4, 2, 0],
				],
				[[4, 2, 0]],
			),
			"latency increase",
		],
		[
			withSublayerOrdering(
				[[4, 2, 4]],
				[
					[4, 2, 5],
					[4, 2, 4],
				],
			),
			"latency increase",
		],
		[withSublayerOrdering([[6, 2, 0]], [[4, 2, 4]]), "decoded picture buffer"],
	] as const) {
		await expect(verify(fixture, "bt709")).rejects.toThrow(field);
	}
});

test("complete NAL overruns stay unsupported while file EOF uses download handling", async () => {
	const bytes = c2Hevc();
	const overrun = Buffer.from(bytes);
	const [mdat] = locate(overrun, "mdat");
	overrun.writeUInt32BE(0xffff_ffff, mdat.start + mdat.header);
	await expect(verify(overrun, "bt709")).rejects.toBeInstanceOf(UnsupportedVideoError);
	await expect(verify(bytes.subarray(0, -1), "bt709")).rejects.toBeInstanceOf(TruncatedVideoError);
});

test("HEVC scans at most 64 NALs and 4 KiB of SEI in each access unit", async () => {
	const bytes = c2Hevc();
	const withMany = (count: number) =>
		changeFirstC2Sample(bytes, (nals) => [
			...Array.from({ length: count }, () => prefixSei(16)),
			...nals,
		]);
	const withSei = (length: number) =>
		changeFirstC2Sample(bytes, (nals) => [prefixSei(2036), prefixSei(length), ...nals]);
	await expect(verify(withMany(62), "bt709")).resolves.toMatchObject({ duration: 4 });
	await expect(verify(withMany(63), "bt709")).rejects.toThrow("NAL count");
	await expect(verify(withSei(2036), "bt709")).resolves.toMatchObject({ duration: 4 });
	await expect(verify(withSei(2037), "bt709")).rejects.toThrow("SEI byte limit");
});

test("accepts a leading AUD and opaque prefix/suffix user data with bounded framing", async () => {
	const bytes = c2Hevc();
	const aud = Buffer.from([70, 1, 0x10]);
	const prefix = prefixSei(16);
	const suffix = Buffer.from(prefix);
	suffix[0] = 80;
	const change = (f: (nals: Buffer[]) => Buffer[]) =>
		verify(changeFirstC2Sample(bytes, f), "bt709");
	await expect(change((nals) => [aud, prefix, ...nals, suffix])).resolves.toMatchObject({
		duration: 4,
	});
	await expect(change((nals) => [aud, aud, ...nals])).rejects.toThrow("delimiter order");
	await expect(change((nals) => [prefix, aud, ...nals])).rejects.toThrow("delimiter order");
	await expect(change((nals) => [suffix, ...nals])).rejects.toThrow("SEI NAL placement");
	await expect(change((nals) => [...nals, prefix])).rejects.toThrow("SEI NAL placement");
	await expect(change(([first, last]) => [first, suffix, last])).rejects.toThrow(
		"coded slice after suffix",
	);
	await expect(change((nals) => [Buffer.from([78, 1, 147, 1, 18, 0x80]), ...nals])).rejects.toThrow(
		"SEI payload type",
	);
	await expect(change(() => [prefix])).rejects.toThrow("no coded picture");
});

test("C2 keeps ordinary AVC and D6 duration, and never authorizes other Save limits", async () => {
	const bytes = c2Hevc();
	await expect(verify(bytes, "bt709", 15)).rejects.toThrow("hvc1 is not allowed");
	await expect(verify(retimeClip(bytes, 31, 4), "bt709")).resolves.toMatchObject({ duration: 31 });
	await expect(verify(retimeClip(bytes, 31001, 4000), "bt709")).rejects.toThrow(
		"presented duration",
	);
	expect(await verify(h264Aac(), "hlg")).toEqual(await verify(h264Aac()));
	const hdr = box("colr", Buffer.from([0x6e, 0x63, 0x6c, 0x78, 0, 9, 0, 18, 0, 9, 0]));
	await expect(
		verify(appendChild(h264Aac(), `${c2SampleTable}/stsd/avc1`, hdr), "hlg"),
	).rejects.toThrow("HDR or unknown transfer");
});

test("C2 accepts all simultaneous Save bounds and refuses one over each", async () => {
	const path = join(directory, "c2-maxima.mp4");
	const profile = saveProfile(30, undefined, "bt709");
	const fixture = await writeC2BoundClip(path);
	expect(Bun.file(path).size).toBe(videoByteLimit);
	expect(fixture).toMatchObject({
		moovBytes: movieByteLimit,
		videoSamples: 1860,
		audioSamples: 1567,
	});
	await expect(verifyVideoFile(path, profile)).resolves.toMatchObject({
		width: 1920,
		height: 1080,
		duration: 31,
		codec: "hevc-main10",
		colour: "bt709",
		tracks: [
			{ type: "video", samples: 1860 },
			{ type: "audio", samples: 1567 },
		],
	});
	// Past the container reads and well before the last of the 1,860 samples.
	const cancelled = new Error("Save cancelled during the sample scan");
	let checks = 0;
	await expect(
		verifyVideoFile(path, profile, undefined, () => {
			if (++checks === 100) throw cancelled;
		}),
	).rejects.toBe(cancelled);
	for (const [bounds, detail] of [
		[{ bytes: videoByteLimit + 1 }, "file size"],
		[{ moovBytes: movieByteLimit + 1 }, "movie box over 4 MiB"],
		[{ videoSamples: 1861 }, "sample count"],
		[{ audioSamples: 1568 }, "sample count"],
	] as const) {
		await rm(path);
		await writeC2BoundClip(path, bounds);
		await expect(verifyVideoFile(path, profile)).rejects.toThrow(detail);
	}
});
