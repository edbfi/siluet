import type { Hash } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import { type FileHandle, open, unlink } from "node:fs/promises";
import { scanAacSample } from "./aac-samples";
import { avcTrackScanner, scanAvcSample } from "./avc-samples";
import { check, UnsupportedVideoError } from "./errors";
import { type Mp4InputProfile, mp4PreparationMilliseconds, mp4SentByteLimit } from "./limits";
import type { ParsedMovie } from "./mp4";
import { readInto, writeAt } from "./positional-io";
import { compareMovies, remuxMovie, trackChunks } from "./remux-movie";
import { readVideoFile } from "./verify-video";

export class ChangedVideoSource extends UnsupportedVideoError {
	constructor() {
		super("video source changed");
	}
}

type Chunk = ReturnType<typeof trackChunks>[number];

async function visitSamples(
	file: FileHandle,
	movie: ParsedMovie,
	chunks: Chunk[],
	buffer: Buffer,
	checkDeadline: () => void,
	visit: (
		sample: Buffer,
		index: number,
		track: ParsedMovie["tracks"][number],
		chunk: Chunk,
	) => void | Promise<void>,
) {
	for (const chunk of chunks) {
		const track = movie.tracks[chunk.trackIndex];
		let position = chunk.start;
		const end = chunk.firstSample + chunk.count;
		for (let i = chunk.firstSample; i < end; i++) {
			const sample = buffer.subarray(0, track.sampleSizes[i]);
			await readInto(file, position, sample, checkDeadline);
			await visit(sample, i, track, chunk);
			position += sample.length;
		}
	}
}

async function writeAndVerify(
	source: FileHandle,
	output: FileHandle,
	movie: ParsedMovie,
	profile: Mp4InputProfile,
	sizes: number[],
	buffer: Buffer,
	checkDeadline: () => void,
	digest?: Hash,
) {
	const track = movie.tracks.find((track) => track.avc);
	const avc = track?.avc;
	check(track && avc, "one AVC track");
	const { bytes, mediaStart, end, chunks } = remuxMovie(movie, sizes);
	check(end <= mp4SentByteLimit, "prepared file size");
	const mdat = Buffer.alloc(8);
	mdat.writeUInt32BE(end - mediaStart + mdat.length);
	mdat.write("mdat", 4, "latin1");
	digest?.update(movie.ftyp).update(bytes).update(mdat);
	await writeAt(output, 0, movie.ftyp, checkDeadline);
	await writeAt(output, movie.ftyp.length, bytes, checkDeadline);
	await writeAt(output, mediaStart - mdat.length, mdat, checkDeadline);
	// Source admission already checked picture boundaries in decode order.
	// These passes follow the physical chunk order preserved by the remux.
	let position = mediaStart;
	await visitSamples(source, movie, chunks, buffer, checkDeadline, async (sample, i, current) => {
		if (current.audio) {
			scanAacSample(sample, current.audio, true);
			digest?.update(sample);
			await writeAt(output, position, sample, checkDeadline);
			position += sample.length;
			return;
		}
		let kept = 0;
		const { length } = scanAvcSample(sample, avc, (start, end) => {
			if (kept !== start) sample.copyWithin(kept, start, end);
			kept += end - start;
		});
		check(length === sizes[i], "source sample size changed");
		digest?.update(sample.subarray(0, length));
		await writeAt(output, position, sample.subarray(0, length), checkDeadline);
		position += length;
	});
	check(position === end, "prepared media size");

	// Re-read the actual file before comparing its retained tables and sample bytes.
	const copy = await readVideoFile(output, { ...profile, layout: "cleaned" }, checkDeadline);
	check(copy.size === end, "prepared file size");
	compareMovies(movie, copy, sizes);
	const other = Buffer.allocUnsafe(Math.max(...copy.tracks.flatMap((track) => track.sampleSizes)));
	let outputPosition = mediaStart;
	await visitSamples(
		source,
		movie,
		chunks,
		buffer,
		checkDeadline,
		async (sample, i, current, chunk) => {
			const prepared = copy.tracks[chunk.trackIndex];
			if (i === chunk.firstSample) outputPosition = prepared.chunks[chunk.index].start;
			const actual = other.subarray(0, prepared.sampleSizes[i]);
			await readInto(output, outputPosition, actual, checkDeadline);
			if (current.audio) {
				scanAacSample(sample, current.audio, true);
				check(actual.equals(sample), "prepared audio sample differs from source");
				outputPosition += actual.length;
				return;
			}
			let compared = 0;
			scanAvcSample(sample, avc, (start, end) => {
				const length = end - start;
				check(
					sample.subarray(start, end).equals(actual.subarray(compared, compared + length)),
					"prepared sample differs from source",
				);
				compared += length;
			});
			check(compared === actual.length, "prepared sample size");
			outputPosition += actual.length;
		},
	);
	return { ...copy.info, bytes: copy.size };
}

/**
 * Inspect a private MP4 source with video only (M1) or optional plain AAC-LC (M2).
 * Supplying a new private destination enables cleaning. Without one, the caller
 * can stage the admitted source as-is. The caller owns the source in either mode.
 */
export async function prepareMp4(
	sourcePath: string,
	{
		cleanedPath,
		audio,
		mini,
		flash,
		extension,
		stage,
	}: {
		cleanedPath?: string;
		audio?: true;
		mini?: true;
		flash?: true;
		extension?: Mp4InputProfile["extension"];
		/** S2 owns the exclusive destination and hashes the intended bytes before disk verification. */
		stage?: {
			source: BigIntStats;
			check: () => void;
			cleaned?: { file: FileHandle; digest: Hash };
		};
	} = {},
) {
	const started = performance.now();
	const checkDeadline = () => {
		stage?.check();
		check(performance.now() - started <= mp4PreparationMilliseconds, "video preparation timed out");
	};
	const source = await open(
		sourcePath,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	);
	try {
		const before = await source.stat({ bigint: true });
		if (
			stage &&
			(before.dev !== stage.source.dev ||
				before.ino !== stage.source.ino ||
				before.size !== stage.source.size ||
				before.ctimeNs !== stage.source.ctimeNs)
		)
			throw new ChangedVideoSource();
		const profile: Mp4InputProfile = {
			kind: "mp4-input",
			layout: "original",
			audio,
			mini,
			flash,
			extension,
		};
		check(before.isFile(), "video source must be a regular file");
		const movie = await readVideoFile(source, profile, checkDeadline);
		const track = movie.tracks.find((track) => track.avc);
		const avc = track?.avc;
		check(track && avc, "one AVC track");
		let prepared = { ...movie.info, bytes: movie.size };
		if (!stage?.cleaned && cleanedPath === undefined)
			check(movie.size <= mp4SentByteLimit, "original file size");
		const buffer = Buffer.allocUnsafe(
			Math.max(...movie.tracks.flatMap((track) => track.sampleSizes)),
		);
		const sizes = new Array<number>(track.samples);
		const scanSource = avcTrackScanner(avc);
		// Inspect pictures in decode order before interleaving chunks for output.
		await visitSamples(
			source,
			movie,
			trackChunks(movie),
			buffer,
			checkDeadline,
			(sample, i, current) => {
				if (current.audio) return scanAacSample(sample, current.audio, false);
				const { primary, length } = scanSource(sample);
				// ISO/IEC 14496-12 §8.6.2 and 14496-15 §5.4.5. An absent stss
				// claims every sample is sync. An explicit table may omit IDRs.
				const sync = track.sync?.has(i + 1) ?? true;
				check(!sync || primary.idr, "sync sample must contain an IDR picture");
				sizes[i] = length;
			},
		);
		const verifySource = async () => {
			const after = await source.stat({ bigint: true });
			if (before.size !== after.size || before.ctimeNs !== after.ctimeNs)
				throw new ChangedVideoSource();
			checkDeadline();
		};
		if (stage?.cleaned) {
			prepared = await writeAndVerify(
				source,
				stage.cleaned.file,
				movie,
				profile,
				sizes,
				buffer,
				checkDeadline,
				stage.cleaned.digest,
			);
			await verifySource();
		} else if (cleanedPath !== undefined) {
			const output = await open(cleanedPath, "wx+", 0o600);
			try {
				try {
					prepared = await writeAndVerify(
						source,
						output,
						movie,
						profile,
						sizes,
						buffer,
						checkDeadline,
					);
					await verifySource();
				} finally {
					await output.close();
				}
			} catch (error) {
				await unlink(cleanedPath);
				throw error;
			}
		} else await verifySource();
		return prepared;
	} finally {
		await source.close();
	}
}
