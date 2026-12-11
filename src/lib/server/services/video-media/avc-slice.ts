import { type checkAvcConfig, checkEbsp, rbsp } from "./avc";
import { bitReader } from "./bits";
import { check } from "./errors";

type Reader = ReturnType<typeof bitReader>;

// ITU-T H.264 (06/2026) §7.3.3 and §7.4.3. The bounded prefix covers two
// lists of at most 32 modifications and weights each, plus reference marking.
const headerBytes = 4096;

function referenceList(read: Reader, refs: number, maxPicNum: number) {
	if (!read.bit()) return;
	for (let i = 0; i <= refs; i++) {
		const operation = read.ue();
		// H.264 §7.4.3.1 forbids the terminator as the first operation in either list.
		if (operation === 3 && i > 0) return;
		check(operation <= 2 && i < refs, "slice reference list modification");
		check(read.ue() < (operation === 2 ? 32 : maxPicNum), "slice reference picture number");
	}
}

function predictionWeights(read: Reader, lists: number[]) {
	check(read.ue() <= 7 && read.ue() <= 7, "slice prediction weight denominator");
	for (const refs of lists) {
		for (let i = 0; i < refs; i++) {
			if (read.bit()) weightAndOffset(read);
			if (read.bit()) {
				weightAndOffset(read);
				weightAndOffset(read);
			}
		}
	}
}

function weightAndOffset(read: Reader) {
	const weight = read.se();
	const offset = read.se();
	check(
		weight >= -128 && weight <= 127 && offset >= -128 && offset <= 127,
		"slice prediction weight",
	);
}

function markingOperand(read: Reader, maximum: number, reason: string) {
	const value = read.ue();
	check(value <= maximum, reason);
	return value;
}

function referenceMarking(read: Reader, idr: boolean, maxPicNum: number) {
	if (idr) return read.bits(2); // no_output_of_prior_pics_flag, long_term_reference_flag
	if (!read.bit()) return 0; // sliding window
	// The adaptive mode retains its ordered commands and operands. A DPB has at
	// most 32 reference fields, with bounded conversion and removal commands.
	const commands: number[] = [];
	for (let i = 0; i < 128; i++) {
		const operation = read.ue();
		if (operation === 0) return commands;
		check(operation <= 6, "slice reference marking operation");
		commands.push(operation);
		if (operation === 1 || operation === 3)
			commands.push(markingOperand(read, maxPicNum - 1, "slice short-term reference number"));
		if (operation === 2)
			commands.push(markingOperand(read, 31, "slice long-term reference number"));
		if (operation === 3 || operation === 6)
			commands.push(markingOperand(read, 15, "slice long-term frame index"));
		if (operation === 4)
			commands.push(markingOperand(read, 16, "slice maximum long-term frame index"));
	}
	check(false, "slice reference marking count");
}

function checkSliceData(read: Reader, lastByte: number, complete: boolean, cabac: number) {
	if (cabac) {
		while (read.remaining() % 8) check(read.bit(), "slice CABAC alignment");
	}
	const trailing = complete ? 32 - Math.clz32(lastByte & -lastByte) : 0;
	// CABAC's nine-bit initial read may include the stop bit (§9.3.1.2, §9.3.4.5).
	const required = Math.max(trailing + 1, cabac ? 9 : 1);
	check(read.remaining() >= required, "coded slice lacks slice data");
}

export function readSlice(nal: Buffer, avc: ReturnType<typeof checkAvcConfig>) {
	const idr = (nal[0] & 31) === 5;
	const referenced = (nal[0] & 0x60) !== 0;
	check(nal.length > 1 && (!idr || referenced), "coded slice NAL header or size");
	checkEbsp(nal, true);
	// Skip escaped CABAC zero words following the RBSP stop bit.
	let end = nal.length;
	while (end >= 4 && nal[end - 1] === 3 && nal[end - 2] === 0 && nal[end - 3] === 0) end -= 3;
	const lastByte = nal[end - 1];
	check(end > 1 && lastByte !== 0, "coded slice trailing byte");
	const bytes = rbsp(nal.subarray(1, Math.min(end, 1 + headerBytes)));
	const read = bitReader(bytes, "slice header");
	const firstMacroblock = read.ue();
	const sliceType = read.ue();
	const type = sliceType % 5;
	check(sliceType <= 9 && type <= 2 && (!idr || type === 2), "slice type");
	const picture = avc.pictures.get(read.ue());
	check(picture, "slice parameter set ID");
	const { sequence } = picture;
	check(idr || !sequence.high10Intra, "High 10 Intra requires IDR pictures"); // Annex A.2.8
	const allowsB = !sequence.baseline && !(sequence.constraints & 0x04); // constraint_set5_flag
	check((allowsB || type !== 1) && (sequence.maxReferences || type === 2), "slice type");
	const frame = read.bits(sequence.frameNumberBits);
	check(!idr || frame === 0, "IDR slice frame number");
	const field = !sequence.frames && read.bit();
	const bottom = field ? read.bit() : 0;
	const macroblockRows =
		field || sequence.mbaff ? sequence.heightUnits : (2 - sequence.frames) * sequence.heightUnits;
	check(firstMacroblock < sequence.widthMbs * macroblockRows, "first slice macroblock");
	const idrId = idr ? read.ue() : 0;
	check(idrId <= 65535, "IDR slice picture ID");
	let order = 0;
	let deltaOrder = 0;
	const hasBottomOrder = picture.bottomFieldOrderPresent && !field;
	if (sequence.order === 0) {
		order = read.bits(sequence.orderBits);
		if (hasBottomOrder) deltaOrder = read.se();
	} else if (sequence.order === 1 && !sequence.deltaOrderAlwaysZero) {
		order = read.se();
		if (hasBottomOrder) deltaOrder = read.se();
	}
	const redundant = picture.redundantCountPresent ? read.ue() : 0;
	check(redundant <= 127, "slice redundant picture count");
	const bipredicted = type === 1;
	const maxPicNum = 2 ** (sequence.frameNumberBits + Number(field));
	if (bipredicted) read.bit(); // direct_spatial_mv_pred_flag
	if (type !== 2) {
		let { refsL0, refsL1 } = picture;
		if (read.bit()) {
			refsL0 = read.ue() + 1;
			if (bipredicted) refsL1 = read.ue() + 1;
		}
		const maxRefs = field ? 32 : 16;
		check(refsL0 <= maxRefs && (!bipredicted || refsL1 <= maxRefs), "slice reference index count");
		referenceList(read, refsL0, maxPicNum);
		if (bipredicted) referenceList(read, refsL1, maxPicNum);
		if (bipredicted ? picture.bipred === 1 : picture.weighted)
			predictionWeights(read, bipredicted ? [refsL0, refsL1] : [refsL0]);
	}
	const marking = referenced ? referenceMarking(read, idr, maxPicNum) : undefined;
	if (picture.cabac && type !== 2) check(read.ue() <= 2, "slice CABAC initialisation");
	const qp = picture.initialQp + read.se();
	check(qp >= 0 && qp <= 51, "slice quantizer");
	if (picture.deblockingPresent) {
		const disable = read.ue();
		check(disable <= 2, "slice deblocking filter");
		if (disable !== 1)
			check(Math.abs(read.se()) <= 6 && Math.abs(read.se()) <= 6, "slice deblocking offset");
	}
	let groupCycle = 0;
	if (picture.sliceGroupChangeRate) {
		const cycles = (sequence.widthMbs * sequence.heightUnits) / picture.sliceGroupChangeRate;
		groupCycle = read.bits(Math.ceil(Math.log2(cycles + 1)));
		check(groupCycle <= Math.ceil(cycles), "slice group change cycle");
	}
	check(end === nal.length || picture.cabac, "slice trailing bits");
	checkSliceData(read, lastByte, end <= 1 + headerBytes, picture.cabac);
	return {
		picture,
		idr,
		idrId,
		referenced,
		marking,
		frame,
		field,
		bottom,
		order,
		deltaOrder,
		firstMacroblock,
		redundant,
		sliceType,
		groupCycle,
	};
}
