import { check } from "./errors";
import { movieByteLimit } from "./limits";
import type { ParsedMovie } from "./mp4";
import type { Box } from "./mp4-boxes";
import { compressorEnd, compressorStart, handlerLength, headerDatesEnd } from "./mp4-input-boxes";

type MoviePart = { size: number; write(output: Buffer, at: number): void };

function raw(bytes: Buffer): MoviePart {
	return {
		size: bytes.length,
		write: (output, at) => {
			bytes.copy(output, at);
		},
	};
}

function withParts(box: Box, parts: MoviePart[]): MoviePart {
	const header = box.bytes.length - box.data.length;
	const size = parts.reduce((total, part) => total + part.size, header);
	return {
		size,
		write(output, at) {
			box.bytes.copy(output, at, 0, header);
			if (header === 16) output.writeBigUInt64BE(BigInt(size), at + 8);
			else output.writeUInt32BE(size, at);
			at += header;
			for (const part of parts) {
				part.write(output, at);
				at += part.size;
			}
		},
	};
}

const changed = (box: Box, data: Buffer) => withParts(box, [raw(data)]);

/** Each track in decode order. Physical order may interleave the tracks. */
export function trackChunks(movie: ParsedMovie) {
	return movie.tracks.flatMap((track, trackIndex) =>
		track.chunks.map((chunk) => ({ ...chunk, trackIndex })),
	);
}

function physicalChunks(movie: ParsedMovie) {
	return trackChunks(movie).sort((a, b) => a.start - b.start);
}

/** Canonical movie bytes, with the original chunk-table type and chunk numbering. */
export function remuxMovie(movie: ParsedMovie, sampleSizes: number[]) {
	const track = movie.tracks.find((track) => track.avc);
	check(track, "one AVC track");
	const { sizeBox } = track;
	const offsets = movie.tracks.map((t) => Buffer.from(t.offsetBox.data));
	const changedSizes = sampleSizes.some((size, i) => size !== track.sampleSizes[i]);
	function part(box: Box): MoviePart {
		const index = movie.tracks.findIndex((t) => t.offsetBox === box);
		if (index !== -1) return changed(box, offsets[index]);
		if (box === sizeBox && changedSizes) {
			const sizes = Buffer.alloc(12 + sampleSizes.length * 4);
			sizes.writeUInt32BE(sampleSizes.length, 8);
			for (const [i, size] of sampleSizes.entries()) sizes.writeUInt32BE(size, 12 + i * 4);
			return changed(box, sizes);
		}
		if (box.type === "mvhd" || box.type === "tkhd" || box.type === "mdhd") {
			const data = Buffer.from(box.data);
			data.fill(0, 4, headerDatesEnd(box));
			return changed(box, data);
		}
		if (box.type === "hdlr") {
			const data = Buffer.alloc(handlerLength);
			box.data.copy(data, 8, 8, 12);
			return changed(box, data);
		}
		const children = movie.children(box);
		if (!children) return raw(box.bytes);
		let prefix = box.data.subarray(0, children.skip);
		if (box.type === "avc1") {
			prefix = Buffer.from(prefix);
			prefix.fill(0, compressorStart, compressorEnd);
		}
		return withParts(box, [raw(prefix), ...children.boxes.map(part)]);
	}
	const tree = part(movie.movie);
	check(tree.size <= movieByteLimit, "movie box over 4 MiB");
	const mediaStart = movie.ftyp.length + tree.size + 8;
	const chunks = physicalChunks(movie);
	let end = mediaStart;
	for (const chunk of chunks) {
		const current = movie.tracks[chunk.trackIndex];
		const target = offsets[chunk.trackIndex];
		const sizes = current === track ? sampleSizes : current.sampleSizes;
		const wide = current.offsetBox.type === "co64";
		if (wide) target.writeBigUInt64BE(BigInt(end), 8 + chunk.index * 8);
		else target.writeUInt32BE(end, 8 + chunk.index * 4);
		for (let i = chunk.firstSample; i < chunk.firstSample + chunk.count; i++) end += sizes[i];
	}
	const bytes = Buffer.allocUnsafe(tree.size);
	tree.write(bytes, 0);
	return { bytes, mediaStart, end, chunks };
}

/** Match retained fields and table bytes against the original parsed movie. */
export function compareMovies(source: ParsedMovie, cleaned: ParsedMovie, sizes: number[]) {
	check(
		source.ftyp.equals(cleaned.ftyp) && source.tracks.length === cleaned.tracks.length,
		"prepared track layout",
	);
	const rewritten = new Set<Box>();
	for (const [index, before] of source.tracks.entries()) {
		const after = cleaned.tracks[index];
		check(
			before.type === after.type &&
				before.offsetBox.type === after.offsetBox.type &&
				before.chunks.length === after.chunks.length,
			"prepared chunk layout",
		);
		rewritten.add(before.offsetBox);
		const expected = before.avc ? sizes : before.sampleSizes;
		const changedSizes = expected.some((size, i) => size !== before.sampleSizes[i]);
		if (changedSizes) rewritten.add(before.sizeBox);
		check(
			after.samples === before.samples &&
				after.fixed === (changedSizes ? 0 : before.fixed) &&
				after.sampleSizes.every((size, i) => size === expected[i]),
			"prepared sample sizes",
		);
	}
	const actual = physicalChunks(cleaned);
	check(
		physicalChunks(source).every(
			({ trackIndex, index, count, firstSample }, i) =>
				trackIndex === actual[i].trackIndex &&
				index === actual[i].index &&
				count === actual[i].count &&
				firstSample === actual[i].firstSample,
		),
		"prepared chunk order",
	);
	function compare(original: Box, copy: Box) {
		check(
			original.type === copy.type &&
				original.bytes.length - original.data.length === copy.bytes.length - copy.data.length,
			"prepared box layout",
		);
		const type = original.type;
		if (rewritten.has(original)) return;
		if (type === "mvhd" || type === "tkhd" || type === "mdhd") {
			const end = headerDatesEnd(original);
			check(
				original.data.subarray(0, 4).equals(copy.data.subarray(0, 4)) &&
					original.data.subarray(end).equals(copy.data.subarray(end)),
				"prepared timing header",
			);
			return;
		}
		if (type === "hdlr") {
			check(
				original.data.subarray(8, 12).equals(copy.data.subarray(8, 12)),
				"prepared handler type",
			);
			return;
		}
		const children = source.children(original);
		if (children) {
			const output = cleaned.children(copy);
			check(output && children.boxes.length === output.boxes.length, "prepared child boxes");
			const same = (start: number, end: number) =>
				original.data.subarray(start, end).equals(copy.data.subarray(start, end));
			check(
				type === "avc1"
					? same(0, compressorStart) && same(compressorEnd, children.skip)
					: same(0, children.skip),
				"prepared container fields",
			);
			for (const [i, child] of children.boxes.entries()) compare(child, output.boxes[i]);
		} else check(original.bytes.equals(copy.bytes), "prepared box differs from source");
	}
	compare(source.movie, cleaned.movie);
}
