import type { SequenceParameters } from "./avc";
import { check } from "./errors";
import { type Box, fields } from "./mp4-boxes";

// H.264 Table E-1. Zero is unspecified. Extended_SAR carries its own spacing.
const spacing = [
	undefined,
	[1, 1],
	[12, 11],
	[10, 11],
	[16, 11],
	[40, 33],
	[24, 11],
	[20, 11],
	[32, 11],
	[80, 33],
	[18, 11],
	[15, 11],
	[64, 33],
	[160, 99],
	[4, 3],
	[3, 2],
	[2, 1],
] as const;

function pixelSpacing(sequence: SequenceParameters, pasp: Box | undefined) {
	const aspect = sequence.vui?.aspect;
	const declared = aspect?.idc === 255 ? aspect.extended : spacing[aspect?.idc ?? 0];
	check(!aspect?.idc || (declared?.[0] && declared[1]), "AVC pixel aspect ratio");
	if (!pasp) return declared ?? ([1, 1] as const);
	const read = fields(pasp);
	const x = read.u32(0);
	const y = read.u32(4);
	check(!declared || x * declared[1] === y * declared[0], "conflicting pixel aspect ratio");
	return [x, y] as const;
}

// ISO/IEC 14496-12 clean aperture. Both edges must lie within the cropped
// picture, so the aperture plus twice the absolute centre offset must fit.
function aperture(clap: Box | undefined, at: 0 | 8, extent: number) {
	if (!clap) return { num: BigInt(extent), den: 1n };
	const read = fields(clap);
	const num = BigInt(read.u32(at));
	const den = BigInt(read.u32(at + 4));
	const offset = BigInt(Math.abs(read.i32(at + 16)));
	const scale = BigInt(read.u32(at + 20));
	check(
		num > 0n && num * scale + 2n * offset * den <= BigInt(extent) * den * scale,
		"clean aperture",
	);
	return { num, den };
}

function checkRange(width: bigint, height: bigint) {
	check(2n * width <= 5n * height && 2n * height <= 5n * width, "extension display ratio");
}

/** M8a only. The sample entry already matches every cropped SPS, including unused sets. */
export function extensionDisplay(
	sequences: ReadonlyMap<number, SequenceParameters>,
	boxes: Box[],
	track: Box,
) {
	const pasp = boxes.find((box) => box.type === "pasp");
	const clap = boxes.find((box) => box.type === "clap");
	let ratio: { num: bigint; den: bigint } | undefined;
	for (const sequence of sequences.values()) {
		const [x, y] = pixelSpacing(sequence, pasp);
		// Check the full presentation as well as the optional clean aperture.
		checkRange(BigInt(sequence.width) * BigInt(x), BigInt(sequence.height) * BigInt(y));
		const width = aperture(clap, 0, sequence.width);
		const height = aperture(clap, 8, sequence.height);
		const num = width.num * height.den * BigInt(x);
		const den = height.num * width.den * BigInt(y);
		check(!ratio || num * ratio.den === den * ratio.num, "conflicting AVC pixel aspect ratio");
		ratio = { num, den };
	}
	check(ratio, "extension display ratio");
	checkRange(ratio.num, ratio.den);
	const read = fields(track);
	check((read.u32(0) & 3) === 3, "extension track flags");
	// Check the ratio in either 16.16 units or Track_size_is_aspect_ratio units.
	const width = BigInt(read.u32(read.length - 8));
	const height = BigInt(read.u32(read.length - 4));
	check(width > 0n && width * ratio.den === height * ratio.num, "extension track display size");
	let a = width;
	let b = height;
	while (b) [a, b] = [b, a % b];
	return { numerator: String(width / a), denominator: String(height / a) };
}
