import { check } from "./errors";
import { type Box, type boxWalker, fields, paddingBoxes } from "./mp4-boxes";

/** Upload preparation keeps these ISO BMFF fields, so each layout must account for its bytes. */
export function fullBox(box: Box, maximumVersion = 0, allowedFlags = 0) {
	const read = fields(box);
	const word = read.u32(0);
	const version = word >>> 24;
	check(
		version <= maximumVersion && !(word & 0xffffff & ~allowedFlags),
		`${box.type} version or flags`,
	);
	return version;
}

const timedLengths = {
	mvhd: [100, 112],
	tkhd: [84, 96],
	mdhd: [24, 36],
} as const;

export function timedHeader(box: Box, type: keyof typeof timedLengths) {
	const version = fullBox(box, 1, type === "tkhd" ? 0xf : 0);
	check(box.data.length === timedLengths[type][version], `${type} layout`);
}

export function headerDatesEnd(box: Box) {
	return box.data[0] === 1 ? 20 : 12;
}

export function checkVideoHeader(box: Box) {
	check(fields(box).u32(0) === 1 && box.data.length === 12, "vmhd layout");
}

export const handlerLength = 25; // FullBox, pre_defined, type, reserved[3], empty C string.
export const compressorStart = 42;
export const compressorEnd = compressorStart + 32;

export function checkHandler(box: Box, cleaned: boolean) {
	fullBox(box);
	check(box.data.length >= handlerLength - 1, "hdlr layout");
	if (cleaned)
		check(
			box.data.length === handlerLength &&
				zeroed(box.data, 4, 8) &&
				zeroed(box.data, 12, handlerLength),
			"hdlr still carries metadata",
		);
}

export function zeroed(bytes: Buffer, start: number, end: number) {
	return bytes.subarray(start, end).every((byte) => byte === 0);
}

export function checkVisualExtensions(boxes: Box[]) {
	const types = new Set<string>();
	for (const box of boxes) {
		check(!types.has(box.type), "duplicate visual sample entry child");
		types.add(box.type);
		const read = fields(box);
		switch (box.type) {
			case "btrt":
				check(read.length === 12, "btrt layout");
				break;
			case "pasp":
				check(read.length === 8 && read.u32(0) && read.u32(4), "pasp layout");
				break;
			case "clap":
				check(
					read.length === 32 && [4, 12, 20, 28].every((at) => read.u32(at) !== 0),
					"clap layout",
				);
				break;
			case "colr": {
				const type = read.latin1(0, 4);
				check(
					(type === "nclc" && read.length === 10) ||
						(type === "nclx" && read.length === 11 && !(read.u8(10) & 0x7f)),
					"colr layout",
				);
				break;
			}
		}
	}
}

/** RollRecoveryEntry and AudioPreRollEntry are both a signed 16-bit roll_distance. */
function groupDescriptions(box: Box, samples: number) {
	const version = fullBox(box, 2);
	const read = fields(box);
	const defaultLength = version ? read.u32(8) : 2;
	const defaultIndex = version === 2 ? read.u32(12) : 0;
	const countAt = 8 + (version ? 4 : 0) + (version === 2 ? 4 : 0);
	const count = read.u32(countAt);
	check(
		count <= samples && defaultIndex <= count && (defaultLength === 0 || defaultLength === 2),
		"sgpd entries",
	);
	let at = countAt + 4;
	for (let i = 0; i < count; i++) {
		const length = defaultLength || read.u32(at);
		if (!defaultLength) at += 4;
		check(length === 2, "sgpd roll distance layout");
		read.i16(at);
		at += length;
	}
	check(at === read.length, "sgpd layout");
	return count;
}

const forbiddenMetadataBoxes = new Set([
	"uuid",
	"jumb",
	"jumd",
	"c2pa",
	"tref",
	"chpl",
	"elng",
	"moof",
	"mvex",
	"sidx",
	"styp",
	"mfra",
	"encv",
	"enca",
	"sinf",
	"pssh",
	"senc",
	"saiz",
	"saio",
]);

/** Look for refused box types in removable user-data and metadata envelopes. */
export function checkMetadata(
	walk: ReturnType<typeof boxWalker>,
	boxes: Box[],
	context: "parent" | "metadata" | "items" = "parent",
) {
	for (const box of boxes) {
		check(!forbiddenMetadataBoxes.has(box.type), "unsupported metadata box");
		if (context === "items" && !paddingBoxes.includes(box.type)) {
			checkMetadata(walk, walk.entries(box, 0), "metadata");
		} else if (box.type === "udta" || box.type === "meta") {
			checkMetadata(walk, walk.entries(box, box.type === "meta" ? 4 : 0), "metadata");
		} else if (context === "metadata" && box.type === "ilst") {
			checkMetadata(walk, walk.entries(box, 0), "items");
		}
	}
}

function groupMap(box: Box, samples: number, descriptions: number) {
	const version = fullBox(box, 1);
	const read = fields(box);
	const countAt = version ? 12 : 8;
	const count = read.u32(countAt);
	let at = countAt + 4;
	check(count <= samples && read.length === at + count * 8, "sbgp layout");
	let mapped = 0;
	for (let i = 0; i < count; i++, at += 8) {
		const run = read.u32(at);
		mapped += run;
		check(run > 0 && mapped <= samples && read.u32(at + 4) <= descriptions, "sbgp entries");
	}
}

function syncSamples(box: Box, samples: number) {
	const read = fields(box);
	const count = read.u32(4);
	check(count <= samples && read.length === 8 + count * 4, "stss layout");
	let previous = 0;
	for (let i = 0; i < count; i++) {
		const sample = read.u32(8 + i * 4);
		check(sample > previous && sample <= samples, "stss entries");
		previous = sample;
	}
}

function dependencies(box: Box, samples: number) {
	check(box.data.length === 4 + samples, "sdtp layout");
	for (const byte of box.data.subarray(4))
		check((byte & 0x30) !== 0x30 && (byte & 0x0c) !== 0x0c && (byte & 3) !== 3, "sdtp entries");
}

export function checkInputSampleTables(stbl: Box[], samples: number) {
	const singular = new Set<string>();
	const descriptions = new Map<string, number>();
	const maps: Box[] = [];
	for (const box of stbl) {
		switch (box.type) {
			case "sgpd": {
				const group = fields(box).latin1(4, 4);
				check(!descriptions.has(group), "duplicate sgpd sample group");
				descriptions.set(group, groupDescriptions(box, samples));
				break;
			}
			case "sbgp":
				maps.push(box);
				break;
			case "stsd":
			case "stsc":
			case "stsz":
			case "stco":
			case "co64":
			case "stts":
			case "ctts":
			case "stss":
			case "sdtp":
				check(!singular.has(box.type), `duplicate ${box.type}`);
				singular.add(box.type);
				fullBox(box, box.type === "ctts" ? 1 : 0);
				if (box.type === "stss") syncSamples(box, samples);
				if (box.type === "sdtp") dependencies(box, samples);
				break;
		}
	}
	const mapped = new Set<string>();
	for (const box of maps) {
		const read = fields(box);
		const group = read.latin1(4, 4);
		const key = `${group}/${read.u8(0) === 1 ? read.u32(8) : 0}`;
		check(!mapped.has(key), "duplicate sbgp sample group");
		mapped.add(key);
		groupMap(box, samples, descriptions.get(group) ?? 0);
	}
}
