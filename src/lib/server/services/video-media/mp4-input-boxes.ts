import { check } from "./errors";
import { type Box, type boxWalker, fields, only, paddingBoxes } from "./mp4-boxes";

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

// ISO/IEC 14496-12:2026 §8.7.2. Self-contained data references use the URL form.
function checkMetadataReferences(walk: ReturnType<typeof boxWalker>, box: Box) {
	fullBox(box);
	const count = fields(box).u32(4);
	const entries = walk.entries(box, 8);
	check(count > 0 && count === entries.length, "metadata data reference count");
	for (const entry of entries)
		check(
			entry.type === "url " && entry.data.length === 4 && fields(entry).u32(0) === 1,
			"external metadata data reference",
		);
	return count;
}

// ISO/IEC 14496-12 §8.11.3. Walk item locations without following any extent.
function checkItemLocations(box: Box, references: number) {
	const version = fullBox(box, 2);
	const read = fields(box);
	const offsetSize = read.u8(4) >>> 4;
	const lengthSize = read.u8(4) & 15;
	const baseSize = read.u8(5) >>> 4;
	const indexSize = read.u8(5) & 15;
	check(
		[offsetSize, lengthSize, baseSize, indexSize].every(
			(size) => size === 0 || size === 4 || size === 8,
		) &&
			(version > 0 || indexSize === 0),
		"metadata item location field size",
	);
	const count = version === 2 ? read.u32(6) : read.u16(6);
	let at = version === 2 ? 10 : 8;
	const idSize = version === 2 ? 4 : 2;
	const entrySize = idSize + (version ? 2 : 0) + 2 + baseSize + 2;
	check(count <= (read.length - at) / entrySize, "metadata item location count");
	for (let i = 0; i < count; i++) {
		at += idSize;
		const method = version ? read.u16(at) : 0;
		check(method <= 2, "metadata item construction method");
		if (version) at += 2;
		check(read.u16(at) <= (method === 0 ? references : 0), "external metadata item");
		at += 2 + baseSize;
		const extents = read.u16(at);
		at += 2 + extents * (indexSize + offsetSize + lengthSize);
		check(at <= read.length, "metadata item location extent");
	}
	check(at === read.length, "metadata item location layout");
}

function checkItemInfoEntry(box: Box) {
	const version = fullBox(box, 3, 1); // item_hidden is the only defined flag.
	check(fields(box).u16(version === 3 ? 8 : 6) === 0, "protected metadata item");
}

function checkItemInfo(walk: ReturnType<typeof boxWalker>, box: Box) {
	const version = fullBox(box, 1);
	const read = fields(box);
	const count = version ? read.u32(4) : read.u16(4);
	const entries = walk.entries(box, version ? 8 : 6, ["infe"]);
	check(entries.length === count, "metadata item info count");
	for (const entry of entries) checkItemInfoEntry(entry);
}

/** Look for refused box types in removable user-data and metadata envelopes. */
export function checkMetadata(
	walk: ReturnType<typeof boxWalker>,
	boxes: Box[],
	context: "parent" | "metadata" | "items" = "parent",
) {
	let references: number | undefined;
	let locations: Box | undefined;
	for (const box of boxes) {
		check(!forbiddenMetadataBoxes.has(box.type), "unsupported metadata box");
		if (context === "items" && !paddingBoxes.includes(box.type)) {
			checkMetadata(walk, walk.entries(box, 0), "metadata");
		} else if (box.type === "udta" || box.type === "meta") {
			checkMetadata(walk, walk.entries(box, box.type === "meta" ? 4 : 0), "metadata");
		} else if (context === "metadata") {
			switch (box.type) {
				case "ilst":
					checkMetadata(walk, walk.entries(box, 0), "items");
					break;
				case "dinf":
				case "dref":
					check(references === undefined, "duplicate metadata data references");
					references = checkMetadataReferences(
						walk,
						box.type === "dref" ? box : only(walk.entries(box, 0, ["dref"]), "dref"),
					);
					break;
				case "iprp":
				case "ipco":
					checkMetadata(walk, walk.entries(box, 0), "metadata");
					break;
				case "iloc":
					check(!locations, "duplicate metadata item location");
					locations = box;
					break;
				case "iinf":
					checkItemInfo(walk, box);
					break;
				case "infe":
					checkItemInfoEntry(box);
					break;
				case "ipro":
					check(false, "protected metadata item");
					break;
			}
		}
	}
	if (locations) checkItemLocations(locations, references ?? 0);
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
	const entries = new Set<number>();
	let previous = 0;
	for (let i = 0; i < count; i++) {
		const sample = read.u32(8 + i * 4);
		check(sample > previous && sample <= samples, "stss entries");
		entries.add(sample);
		previous = sample;
	}
	return entries;
}

function dependencies(box: Box, samples: number) {
	check(box.data.length === 4 + samples, "sdtp layout");
	const flags = box.data.subarray(4);
	for (const byte of flags)
		check((byte & 0x30) !== 0x30 && (byte & 0x0c) !== 0x0c && (byte & 3) !== 3, "sdtp entries");
	return flags;
}

export function checkInputSampleTables(stbl: Box[], samples: number) {
	const singular = new Set<string>();
	const descriptions = new Map<string, number>();
	const maps: Box[] = [];
	let sync: Set<number> | undefined;
	let sampleDependencies: Buffer | undefined;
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
				if (box.type === "stss") sync = syncSamples(box, samples);
				if (box.type === "sdtp") sampleDependencies = dependencies(box, samples);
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
	return { sync, sampleDependencies };
}
