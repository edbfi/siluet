import type { checkAacConfig } from "./aac";
import { aacBandOffsets } from "./aac-bands";
import { readScaleFactor, readSpectralData } from "./aac-huffman";
import type { bitReader } from "./bits";
import { check } from "./errors";

type Bits = ReturnType<typeof bitReader>;
type Config = ReturnType<typeof checkAacConfig>;
type WindowInfo = ReturnType<typeof windowInfo>;

function windowInfo(bits: Bits, config: Config) {
	check(!bits.bit(), "AAC reserved ICS bit");
	const short = bits.bits(2) === 2;
	bits.bit(); // window_shape
	const maxSfb = bits.bits(short ? 4 : 6);
	const offsets = aacBandOffsets(config.sampleRate, config.frameLength, short);
	check(maxSfb < offsets.length, "AAC scalefactor band count");
	const groups = [1];
	if (short) {
		for (let i = 1; i < 8; i++) {
			if (bits.bit()) groups[groups.length - 1]++;
			else groups.push(1);
		}
	} else check(!bits.bit(), "AAC-LC prediction");
	return { short, maxSfb, groups, offsets };
}

type Section = { book: number; bands: number; coefficients: number };

/** A section spans consecutive bands in every window of a group. */
function readSections(bits: Bits, info: WindowInfo, intensity: boolean) {
	const { groups, maxSfb, short, offsets } = info;
	const width = short ? 3 : 5;
	const escapeValue = (1 << width) - 1;
	const sections: Section[] = [];
	for (const windows of groups) {
		for (let start = 0; start < maxSfb; ) {
			const book = bits.bits(4);
			check(book !== 12 && (book < 14 || intensity), "AAC section codebook");
			let end = start;
			let increment: number;
			do {
				increment = bits.bits(width);
				end += increment;
				check(end <= maxSfb, "AAC section overrun");
			} while (increment === escapeValue);
			check(end > start, "empty AAC section");
			sections.push({
				book,
				bands: end - start,
				coefficients: windows * (offsets[end] - offsets[start]),
			});
			start = end;
		}
	}
	return sections;
}

/** Only spectral bands contribute to the differential scalefactor initialized by global_gain. */
function readScales(bits: Bits, sections: Section[], gain: number) {
	let firstNoise = true;
	for (const { book, bands } of sections) {
		if (!book) continue;
		for (let i = 0; i < bands; i++) {
			if (book === 13 && firstNoise) {
				bits.bits(9); // first noise energy is PCM
				firstNoise = false;
			} else if (book >= 13) {
				readScaleFactor(bits); // noise energy or intensity position
			} else {
				gain += readScaleFactor(bits);
				check(gain >= 0 && gain <= 255, "AAC scalefactor");
			}
		}
	}
}

function readPulses(bits: Bits, { short, offsets }: WindowInfo) {
	check(!short, "AAC short-window pulse");
	const count = 1 + bits.bits(2);
	const start = bits.bits(6);
	check(start < offsets.length - 1, "AAC pulse band");
	let line = offsets[start];
	for (let i = 0; i < count; i++) {
		line += bits.bits(5);
		check(line < offsets[offsets.length - 1], "AAC pulse position");
		bits.bits(4); // pulse_amp
	}
}

/** Temporal noise shaping is signalled per window, even for grouped short windows. */
function readTns(bits: Bits, short: boolean) {
	for (let window = 0; window < (short ? 8 : 1); window++) {
		const filters = bits.bits(short ? 1 : 2);
		if (!filters) continue;
		const resolution = 3 + bits.bit();
		for (let i = 0; i < filters; i++) {
			bits.bits(short ? 4 : 6); // length
			const order = bits.bits(short ? 3 : 5);
			check(order <= (short ? 7 : 12), "AAC-LC TNS filter order");
			if (!order) continue;
			bits.bit(); // direction
			const width = resolution - bits.bit(); // coef_compress
			bits.bits(order * width);
		}
	}
}

/** ISO/IEC 14496-3 §4.4, single_channel_element or channel_pair_element. */
export function readChannelElement(bits: Bits, config: Config) {
	bits.bits(4); // element_instance_tag
	const common = config.channels === 2 && bits.bit() ? windowInfo(bits, config) : undefined;
	if (common) {
		const mask = bits.bits(2);
		check(mask !== 3, "AAC stereo mask");
		if (mask === 1) {
			for (const _ of common.groups) bits.bits(common.maxSfb);
		}
	}
	for (let channel = 0; channel < config.channels; channel++) {
		const gain = bits.bits(8);
		const info = common ?? windowInfo(bits, config);
		const sections = readSections(bits, info, common !== undefined && channel === 1);
		readScales(bits, sections, gain);
		if (bits.bit()) readPulses(bits, info);
		if (bits.bit()) readTns(bits, info.short);
		check(!bits.bit(), "AAC gain control");
		for (const { book, coefficients } of sections) {
			if (book > 0 && book <= 11) readSpectralData(bits, book, coefficients);
		}
	}
}
