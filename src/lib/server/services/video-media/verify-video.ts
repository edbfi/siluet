import { constants } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { refuseEbml, sniffBytes } from "./container";
import {
	checkContentCredentials,
	checkUuidType,
	contentCredentialsPrefix,
} from "./content-credentials";
import { check, TruncatedVideoError } from "./errors";
import { checkHevcTrack } from "./hevc-samples";
import {
	type FrameAllowance,
	movieByteLimit,
	mp4AttachedByteLimit,
	mp4SentByteLimit,
	saveProfile,
	type VideoProfile,
	videoByteLimit,
} from "./limits";
import { parseMovie, type Span } from "./mp4";
import { boxHeader, paddingBoxes } from "./mp4-boxes";
import { readAt } from "./positional-io";

const cleanTopLevel = ["ftyp", "moov", "mdat"];
const topLevel = new Set([...cleanTopLevel, ...paddingBoxes, "uuid"]);
const fileTypeByteLimit = 4096;
const topLevelBoxLimit = 4096;
const truncated = () => new TruncatedVideoError();

/** Read one file descriptor with bounded box buffers and positional reads for C2 samples. */
export async function readVideoFile(
	file: FileHandle,
	profile: VideoProfile,
	checkDeadline?: () => void,
) {
	const input = profile.kind === "mp4-input";
	const cleaned = input && profile.layout === "cleaned";
	const { size } = await file.stat();
	const byteLimit = input ? (cleaned ? mp4SentByteLimit : mp4AttachedByteLimit) : videoByteLimit;
	check(size > 0 && size <= byteLimit, "file size");
	// Reclaim transfer chunks before a large C2 scan allocates its movie and HEVC tables.
	// With a full 4 MiB moov, retaining the chunks pushed isolated peaks above 85⅓ MiB.
	if (profile.kind === "save" && profile.c2Colour && size >= videoByteLimit / 2) {
		checkDeadline?.();
		Bun.gc(true);
	}
	const read = (at: number, length: number) => readAt(file, at, length, checkDeadline);
	refuseEbml(await read(0, Math.min(sniffBytes, size)), size, input);
	let ftyp: Buffer | undefined;
	let moov: Buffer | undefined;
	const media: Span[] = [];
	let credentials = false;
	let boxes = 0;
	for (let at = 0; at < size; ) {
		check(++boxes <= topLevelBoxLimit, "too many boxes");
		// Up to a 64-bit header and a `uuid` extended type.
		const head = await read(at, Math.min(32, size - at));
		// Refuse a foreign type before its size, so a complete non-MP4 file is not truncated.
		if (head.length >= 8) {
			const type = head.toString("latin1", 4, 8);
			const detail =
				type === "moof"
					? "fragmented MP4"
					: input
						? "unexpected top-level box"
						: `${type} at the top level`;
			check(cleaned ? type === cleanTopLevel[boxes - 1] : topLevel.has(type), detail);
			if (type === "uuid") checkUuidType(head);
		}
		const { type, size: length, header } = boxHeader(head, 0, size - at, truncated);
		if (type === "ftyp") {
			check(!ftyp && length <= fileTypeByteLimit, "file type box");
			ftyp = await read(at, length);
		} else if (type === "moov") {
			check(!moov, "one movie box");
			check(length <= movieByteLimit, "movie box over 4 MiB");
			moov = await read(at, length);
		} else if (type === "uuid") {
			const prefix = await read(at, Math.min(length, contentCredentialsPrefix));
			checkContentCredentials(prefix, header, length);
			check(!credentials, "one content credentials box");
			check(ftyp && !moov && !media.length, "content credentials position");
			credentials = true;
		} else if (type === "mdat") media.push({ start: at + header, end: at + length });
		at += length;
	}
	check(ftyp, "file type box");
	// A download cut exactly at a box boundary ends before the movie or its media.
	if (!moov || !media.length) throw truncated();
	const movie = parseMovie(ftyp, moov, media, profile);
	for (const track of movie.tracks) {
		if (track.hevc) await checkHevcTrack(file, track, track.hevc, checkDeadline);
	}
	return { ...movie, size };
}

/**
 * Verify a file's structure under a Save or input profile. Save callers may
 * supply the job's seconds (null for legacy jobs) and frame allowance directly.
 */
export async function verifyVideoFile(
	path: string,
	profile: VideoProfile | number | null,
	frameAllowance?: FrameAllowance,
	checkDeadline?: () => void,
) {
	const selected =
		typeof profile === "object" && profile !== null
			? profile
			: saveProfile(profile, frameAllowance);
	const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
	try {
		return (await readVideoFile(file, selected, checkDeadline)).info;
	} finally {
		await file.close();
	}
}
