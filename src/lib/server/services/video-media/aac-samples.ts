import type { checkAacConfig } from "./aac";
import { readChannelElement } from "./aac-channel";
import { bitReader } from "./bits";
import { check } from "./errors";

type Fill = { start: number; end: number };

/** ISO/IEC 14496-3, subpart 4, fill_element and extension_payload. Counts include the type nibble. */
function readFill(bits: ReturnType<typeof bitReader>, sampleBits: number, clear: Fill[]) {
	let count = bits.bits(4);
	if (count === 15) count += bits.bits(8) - 1;
	if (count === 0) return;
	const type = bits.bits(4);
	if (type === 0) {
		const start = sampleBits - bits.remaining();
		const length = count * 8 - 4;
		for (let i = 0; i < length; i++) bits.bit();
		clear.push({ start, end: start + length });
		return;
	}
	check(type === 1, "AAC extension type");
	check(bits.bits(4) === 0, "AAC fill nibble");
	for (let i = 1; i < count; i++) check(bits.bits(8) === 0xa5, "AAC fill byte");
}

/** Walk exactly one plain AAC-LC raw_data_block. Only clean a fully admitted sample. */
export function scanAacSample(
	sample: Buffer,
	config: ReturnType<typeof checkAacConfig>,
	clean: boolean,
): void {
	check(config.plain, "plain AAC-LC required");
	const sampleBits = sample.length * 8;
	// ISO/IEC 14496-3 §4.5.3.1 includes fill and alignment in the decoder input buffer.
	check(sampleBits <= 6144 * config.channels, "AAC access unit size");
	const bits = bitReader(sample, "AAC sample");
	const clear: Fill[] = [];
	let found = false;
	for (;;) {
		const id = bits.bits(3);
		if (id === 7) break;
		if (id === 6) {
			readFill(bits, sampleBits, clear);
			continue;
		}
		check(id === 0 || id === 1, "unsupported AAC element");
		check(!found && id + 1 === config.channels, "AAC channel element");
		readChannelElement(bits, config);
		found = true;
	}
	check(found, "missing AAC channel element");
	check(bits.remaining() < 8, "trailing AAC sample bytes");
	check(bits.bits(bits.remaining()) === 0, "AAC alignment");
	if (clean) {
		for (const { start, end } of clear) {
			for (let i = start; i < end; i++) sample[i >> 3] &= ~(1 << (7 - (i & 7)));
		}
	}
}
