import { bitReader } from "./bits";
import { check } from "./errors";
import { fields } from "./mp4-boxes";

// MPEG-4 audio in MP4: esds (ISO/IEC 14496-1 §7.2.6) to AudioSpecificConfig (14496-3 §1.6.2.1).

const rates = [
	96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
];
const mpeg4Audio = 0x40;
const audioStream = 5;
const aacLc = 2;
const syncExtension = 0x2b7;
const sbr = 5;

/**
 * Read the rest of GASpecificConfig and any backward-compatible sync extension after it
 * (14496-3 §1.6.2.1, §4.4.1). Plain AAC-LC has no extension, or one with object type 5 that
 * declares SBR absent followed only by zero padding, which also rules out PS. Anything else,
 * including trailing bits that are not a sync extension, is not plain. Never refuses: D6 accepts these configurations.
 */
function plainLowComplexity(bits: ReturnType<typeof bitReader>, input: boolean) {
	const take = (count: number) => (bits.remaining() >= count ? bits.bits(count) : -1);
	const dependsOnCoreCoder = take(1);
	if (dependsOnCoreCoder === 1 && (input || take(14) < 0)) return false; // coreCoderDelay
	const extensionFlag = take(1);
	// AAC-LC must carry extensionFlag = 0 (14496-3 GASpecificConfig semantics).
	if (extensionFlag !== 0) return false;
	if (bits.remaining() >= 16) {
		if (take(11) !== syncExtension || take(5) !== sbr || take(1) !== 0) return false;
	} else if (!input) return true;
	// Input keeps the descriptor verbatim. Only its final byte may contain alignment bits.
	if (input && bits.remaining() >= 8) return false;
	// PS is signalled only after SBR present, so only zero padding may follow SBR absent.
	while (bits.remaining() > 0) if (take(1) !== 0) return false;
	return true;
}

/**
 * Read the descriptors in an `esds` payload and accept only AAC-LC, ≤ 48 kHz, mono or stereo.
 * Returns the samples per access unit from GASpecificConfig's frameLengthFlag, and whether
 * the configuration is plain AAC-LC with no SBR or PS signalled.
 */
export function checkAacConfig(esds: Buffer, input = false) {
	const read = fields(esds);
	check(read.u32(0) === 0, "esds version");
	let at = 4;
	const descriptor = (tag: number) => {
		check(read.u8(at) === tag, `descriptor ${tag}`);
		at++;
		let length = 0;
		for (let i = 0; ; i++) {
			check(i < 4, "descriptor length");
			const byte = read.u8(at++);
			length = length * 128 + (byte & 0x7f);
			if (!(byte & 0x80)) break;
		}
		check(at + length <= read.length, "descriptor overruns esds");
		return at + length;
	};
	const esEnd = descriptor(0x03);
	at += 2; // ES_ID
	const flags = read.u8(at++);
	check(!(flags & 0x40), "external audio reference");
	if (input) check(!(flags & 0x80), "dependent audio stream");
	if (flags & 0x80) at += 2;
	if (flags & 0x20) at += 2;
	const decoderEnd = descriptor(0x04);
	check(read.u8(at) === mpeg4Audio, "audio object type indication");
	check(read.u8(at + 1) >> 2 === audioStream, "audio stream type");
	at += 13;
	const configEnd = descriptor(0x05);
	const bits = bitReader(read.bytes(at, configEnd - at), "AudioSpecificConfig");
	if (input) {
		check(esEnd === read.length && configEnd === decoderEnd, "esds descriptor layout");
		at = configEnd;
		const slEnd = descriptor(0x06);
		// MP4 uses the predefined SL configuration (ISO/IEC 14496-14).
		check(slEnd === esEnd && slEnd === at + 1 && read.u8(at) === 2, "SL descriptor layout");
	}
	let type = bits.bits(5);
	if (type === 31) type = 32 + bits.bits(6);
	check(type === aacLc, `audio object type ${type}`);
	const index = bits.bits(4);
	const sampleRate = index === 15 ? bits.bits(24) : (rates[index] ?? 0);
	// Bound the input priming allowance even when an explicit rate bypasses the index.
	check(sampleRate >= (input ? 7350 : 1) && sampleRate <= 48000, "audio sample rate");
	const channels = bits.bits(4);
	check(channels === 1 || channels === 2, "audio channel count");
	const frameLength = bits.bit() ? 960 : 1024;
	const plain = plainLowComplexity(bits, input);
	if (input) check(plain, "expected plain AAC-LC");
	return { sampleRate, channels, frameLength, plain };
}
