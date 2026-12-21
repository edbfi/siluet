import { checkAacConfig } from "./aac";
import { checkAvcConfig, checkTransfer } from "./avc";
import { check } from "./errors";
import { extensionDisplay } from "./extension-display";
import { checkHevcConfig } from "./hevc-config";
import {
	type FrameAllowance,
	happyWanPreviewTrial,
	inputAudioFits,
	inputPictureFits,
	type Mp4InputProfile,
	mp4InputMaximumSeconds,
	mp4InputMinimumSeconds,
	mp4InputSamples,
	mp4MiniMinimumSeconds,
	mp4SampleByteLimit,
	pictureFits,
	saveProfile,
	seedanceProPreviewTrial,
	type VideoProfile,
} from "./limits";
import {
	admissionMovieRules,
	type Box,
	boxWalker,
	c2MovieRules,
	cleanedMovieRules,
	fields,
	movieRules,
	only,
	removableMovieBoxes,
} from "./mp4-boxes";
import {
	checkHandler,
	checkInputSampleTables,
	checkMetadata,
	checkVideoHeader,
	checkVisualExtensions,
	compressorEnd,
	compressorStart,
	fullBox,
	headerDatesEnd,
	timedHeader,
	zeroed,
} from "./mp4-input-boxes";

// Checks a buffered `moov` against the file's `mdat` spans (D6). Sample tables must
// map every sample into media data, and each track's timeline must agree with its
// header and edit list. The file reader checks C2 sample headers before playback.

export type Span = { start: number; end: number };
type Chunk = Span & { index: number; firstSample: number; count: number };
type Walker = ReturnType<typeof boxWalker>;
/** A duration in movie-timescale ticks, as the fraction num / den. */
type Ticks = { num: bigint; den: bigint };
/** The presented edit: its media start and its length in movie ticks. */
type Edit = { time: number; segment: number };

const brands = ["isom", "iso2", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "M4V "];

/** Timescale and duration from an `mvhd` or `mdhd` payload. */
function header(box: Box) {
	const read = fields(box);
	const version = read.u8(0);
	check(version <= 1, `${box.type} version`);
	const scale = version ? read.u32(20) : read.u32(12);
	const duration = version ? read.u64(24) : read.u32(16);
	check(scale > 0, `${box.type} timescale`);
	return { scale, duration };
}

/** ISO/IEC 14496-12 §§8.2.2, 8.3.2. C2 and M8a use unity matrices. */
function checkDisplayMatrix(box: Box, type: "mvhd" | "tkhd", profile: "HEVC" | "extension") {
	timedHeader(box, type);
	const read = fields(box);
	const matrixAt = 36 + (type === "tkhd" ? 4 : 0) + (read.u8(0) === 1 ? 12 : 0);
	const unity = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000];
	check(
		unity.every((value, i) => read.u32(matrixAt + i * 4) === value),
		`${profile} ${type} display matrix`,
	);
}

/** Entries of a full-box table whose rows are `width` bytes after an entry count. */
function table(box: Box, width: number, max: number) {
	const read = fields(box);
	const count = read.u32(4);
	check(count > 0 && count <= max && read.length === 8 + count * width, `${box.type} entries`);
	return { read, count, row: (i: number) => 8 + i * width };
}

function sampleEntry(
	walk: Walker,
	stbl: Box[],
	video: boolean,
	profile: VideoProfile,
	trackHeader: Box,
) {
	const description = only(stbl, "stsd");
	check(fields(description).u32(4) === 1, "one sample description");
	const entries = walk.children(description);
	check(entries.length === 1, "one sample description");
	const [entry] = entries;
	const c2Colour = profile.kind === "save" && profile.c2Colour;
	const hevcColour = video && entry.type === "hvc1" && c2Colour;
	check(
		hevcColour || entry.type === (video ? "avc1" : "mp4a"),
		profile.kind === "save"
			? `${entry.type} in a ${video ? "video" : "sound"} track`
			: "video sample entry",
	);
	const read = fields(entry);
	check(read.u16(6) === 1, "data reference index");
	const extensions = walk.children(entry);
	const input = profile.kind === "mp4-input";
	if (!video) {
		check(read.u16(8) === 0, "sound sample entry version");
		if (input) {
			const rates = extensions.filter((box) => box.type === "btrt");
			check(rates.length <= 1 && (!rates.length || rates[0].data.length === 12), "btrt layout");
		}
		return {
			picture: null,
			audio: checkAacConfig(only(extensions, "esds").data, input),
			avc: null,
			hevc: null,
		};
	}
	const width = read.u16(24);
	const height = read.u16(26);
	if (hevcColour) {
		check(width === 1920 && height === 1080, "HEVC picture size");
		return {
			picture: { width, height },
			audio: null,
			avc: null,
			hevc: checkHevcConfig(extensions, hevcColour),
		};
	}
	const trial = profile.kind === "wide-avc-trial";
	if (trial) {
		const { edge, area } = profile.displayed;
		check(
			width > 0 && height > 0 && width <= edge && height <= edge && width * height <= area,
			"picture size",
		);
	} else {
		check(
			input ? inputPictureFits(width, height) : pictureFits(width, height, profile.frameAllowance),
			"picture size",
		);
	}
	const avc = checkAvcConfig(
		only(extensions, "avcC").data,
		width,
		height,
		input,
		trial ? profile.coded : undefined,
	);
	if (input) {
		checkVisualExtensions(extensions);
		if (profile.layout === "cleaned")
			check(zeroed(entry.data, compressorStart, compressorEnd), "avc1 compressor name");
	}
	for (const color of extensions.filter((b) => b.type === "colr")) {
		const value = fields(color);
		check(["nclx", "nclc"].includes(value.latin1(0, 4)), "colour description");
		checkTransfer(value.u16(6));
	}
	const displayRatio =
		input && profile.extension
			? extensionDisplay(avc.sequences, extensions, trackHeader)
			: undefined;
	return { picture: { width, height }, audio: null, avc, hevc: null, displayRatio };
}

/** Each sample's decode time, composition offset and duration, in media ticks. */
function timing(stbl: Box[], samples: number, limit: number) {
	const decode = table(only(stbl, "stts"), 8, limit);
	const durations: number[] = [];
	for (let i = 0; i < decode.count; i++) {
		const count = decode.read.u32(decode.row(i));
		const delta = decode.read.u32(decode.row(i) + 4);
		check(count > 0 && delta > 0 && durations.length + count <= samples, "stts entries");
		for (let j = 0; j < count; j++) durations.push(delta);
	}
	check(durations.length === samples, "stts sample count");
	const offsets = new Array<number>(samples).fill(0);
	const ctts = stbl.filter((b) => b.type === "ctts");
	check(ctts.length <= 1, "one ctts");
	if (ctts.length) {
		const composition = table(ctts[0], 8, limit);
		const signed = composition.read.u8(0) === 1;
		check(composition.read.u8(0) <= 1, "ctts version");
		let sample = 0;
		for (let i = 0; i < composition.count; i++) {
			const count = composition.read.u32(composition.row(i));
			const offset = signed
				? composition.read.i32(composition.row(i) + 4)
				: composition.read.u32(composition.row(i) + 4);
			check(count > 0 && sample + count <= samples, "ctts entries");
			for (let j = 0; j < count; j++) offsets[sample++] = offset;
		}
		check(sample === samples, "ctts sample count");
	}
	return { durations, offsets };
}

/** Map every sample into one `mdat` span and record its byte range. */
function placement(stbl: Box[], media: Span[], limit: number, input: boolean, checkSync: boolean) {
	const sizeBox = only(stbl, "stsz");
	const sizes = fields(sizeBox);
	const fixed = sizes.u32(4);
	const samples = sizes.u32(8);
	check(samples > 0 && samples <= limit, "sample count");
	check(sizes.length === 12 + (fixed ? 0 : samples * 4), "stsz entries");
	const sampleTables = checkSync ? checkInputSampleTables(stbl, samples) : undefined;
	const sampleSizes: number[] = [];
	const spans: Chunk[] = [];
	const offsets = stbl.filter((b) => b.type === "co64" || b.type === "stco");
	check(offsets.length === 1, "one chunk offset table");
	const wide = offsets[0].type === "co64";
	const chunks = table(offsets[0], wide ? 8 : 4, limit);
	const mapping = table(only(stbl, "stsc"), 12, chunks.count);
	let previous = 0;
	for (let i = 0; i < mapping.count; i++) {
		const first = mapping.read.u32(mapping.row(i));
		check(
			first > previous &&
				first <= chunks.count &&
				mapping.read.u32(mapping.row(i) + 4) > 0 &&
				mapping.read.u32(mapping.row(i) + 8) === 1,
			"stsc entries",
		);
		previous = first;
	}
	check(mapping.read.u32(mapping.row(0)) === 1, "stsc starts at the first chunk");
	let sample = 0;
	let run = 0;
	for (let i = 0; i < chunks.count; i++) {
		if (run + 1 < mapping.count && mapping.read.u32(mapping.row(run + 1)) === i + 1) run++;
		const start = wide ? chunks.read.u64(chunks.row(i)) : chunks.read.u32(chunks.row(i));
		const count = mapping.read.u32(mapping.row(run) + 4);
		check(sample + count <= samples, "chunk map exceeds the sample count");
		const firstSample = sample;
		let end = start;
		for (let j = 0; j < count; j++, sample++) {
			const length = fixed || sizes.u32(12 + sample * 4);
			check(length > 0, "empty sample");
			if (input) check(length <= mp4SampleByteLimit, "sample over 8 MiB");
			sampleSizes.push(length);
			end += length;
		}
		check(
			media.some((span) => start >= span.start && end <= span.end),
			"chunk outside media data",
		);
		spans.push({ start, end, index: i, firstSample, count });
	}
	check(sample === samples, "chunk map misses samples");
	return {
		samples,
		sampleSizes,
		chunks: spans,
		sizeBox,
		offsetBox: offsets[0],
		fixed,
		sync: sampleTables?.sync,
		sampleDependencies: sampleTables?.sampleDependencies,
	};
}

/** The presented duration of one track in movie ticks, from its composition timeline and edits. */
function presentation(
	walk: Walker,
	trak: Box[],
	movieScale: number,
	media: { scale: number; durations: number[]; offsets: number[] },
	input: boolean,
): Ticks & { edit: Edit | null } {
	let decode = 0;
	let earliest = Number.POSITIVE_INFINITY;
	let end = Number.NEGATIVE_INFINITY;
	const starts: number[] = [];
	const ends: number[] = [];
	for (const [i, duration] of media.durations.entries()) {
		const start = decode + media.offsets[i];
		starts.push(start);
		ends.push(start + duration);
		earliest = Math.min(earliest, start);
		end = Math.max(end, start + duration);
		decode += duration;
	}
	const edits = trak.filter((b) => b.type === "edts");
	check(edits.length <= 1, "one edit box");
	const movie = BigInt(movieScale);
	const scale = BigInt(media.scale);
	if (!edits.length) {
		check(earliest >= 0, "composition before the presentation start");
		return { num: BigInt(end) * movie, den: scale, edit: null };
	}
	const box = only(walk.children(edits[0]), "elst");
	if (input) fullBox(box, 1);
	const list = fields(box);
	const version = list.u8(0);
	check(version <= 1, "elst version");
	const width = version ? 20 : 12;
	const count = list.u32(4);
	check(count >= 1 && count <= 2 && list.length === 8 + count * width, "edit list shape");
	if (input) check(count === 1, "leading empty edit");
	const edit = (i: number) => {
		const at = 8 + i * width;
		return {
			segment: version ? list.u64(at) : list.u32(at),
			time: version ? list.i64(at + 8) : list.i32(at + 4),
			rate: list.u32(at + (version ? 16 : 8)),
		};
	};
	const empty = count === 2 ? edit(0) : null;
	check(!empty || empty.time === -1, "only one leading empty edit");
	const { segment, time, rate } = edit(count - 1);
	check(rate === 0x10000, "edit rate other than 1");
	check(segment > 0, "empty presented edit");
	check(time >= 0, "presented edit media time");
	// The edit starts inside the composition timeline and ends within one movie tick of it.
	check(time >= earliest && time < end, "edit starts outside the composition timeline");
	const first = BigInt(time);
	const length = BigInt(segment);
	check(
		(length - 1n) * scale <= (BigInt(end) - first) * movie,
		"edit ends past the composition timeline",
	);
	check(
		starts.some(
			(start, i) => BigInt(start) * movie < first * movie + length * scale && ends[i] > time,
		),
		"edit selects no sample",
	);
	return {
		num: BigInt(segment) + BigInt(empty?.segment ?? 0),
		den: 1n,
		edit: empty ? null : { time, segment },
	};
}

/**
 * Muxer compatibility (D6): some muxers write an AAC track's `mdhd` without its encoder
 * priming. Excuse that only for plain AAC-LC with 1,024-sample frames and no composition
 * offsets, when the single edit skips exactly the first access unit and presents the rest of
 * the decode timeline to within one movie tick.
 */
function primingExcluded(
	audio: { sampleRate: number; frameLength: number; plain: boolean },
	media: { scale: number; duration: number; durations: number[]; offsets: number[] },
	movieScale: number,
	edit: Edit | null,
) {
	if (audio.frameLength !== 1024 || !audio.plain || !edit) return false;
	const scale = BigInt(media.scale);
	// The edit skips one access unit, in media ticks: time / scale = 1,024 / sampleRate.
	if (BigInt(edit.time) * BigInt(audio.sampleRate) !== 1024n * scale) return false;
	const priming = edit.time;
	const total = media.durations.reduce((sum, value) => sum + value, 0);
	if (media.durations[0] !== priming || media.duration !== total - priming) return false;
	if (media.offsets.some((offset) => offset !== 0)) return false;
	// The edit's end and the decode end, both in units of 1 / (media × movie timescale) seconds.
	const movie = BigInt(movieScale);
	const gap = BigInt(edit.time) * movie + BigInt(edit.segment) * scale - BigInt(total) * movie;
	return gap <= scale && gap >= -scale;
}

function preparationDates(box: Box, type: "mvhd" | "tkhd" | "mdhd", cleaned: boolean) {
	timedHeader(box, type);
	if (cleaned) check(zeroed(box.data, 4, headerDatesEnd(box)), `${type} dates`);
}

function inputDuration(profile: Mp4InputProfile, duration: bigint, scale: bigint, detail: string) {
	const minimum =
		profile.mini || profile.extension ? mp4MiniMinimumSeconds : mp4InputMinimumSeconds;
	check(
		duration >= BigInt(minimum) * scale && duration <= BigInt(mp4InputMaximumSeconds) * scale,
		detail,
	);
}

function longer(a: Ticks, b: Ticks): Ticks {
	return a.num * b.den >= b.num * a.den ? a : b;
}

// Edited segments use movie ticks. For unedited tracks cancel the movie scale
// before conversion so an exact 15 s cannot round above the cap.
function inputSeconds(ticks: Ticks, movieScale: number) {
	return ticks.den === 1n
		? Number(ticks.num) / movieScale
		: Number(ticks.num / BigInt(movieScale)) / Number(ticks.den);
}

function exactSeconds(ticks: Ticks, movieScale: number, playback: Ticks) {
	const denominator = ticks.den * BigInt(movieScale);
	let divisor = ticks.num;
	let remainder = denominator;
	while (remainder) [divisor, remainder] = [remainder, divisor % remainder];
	return {
		numerator: String(ticks.num / divisor),
		denominator: String(denominator / divisor),
		...(ticks.num * playback.den > playback.num * ticks.den && { longer: true as const }),
	};
}

function track(walk: Walker, trak: Box, media: Span[], movieScale: number, profile: VideoProfile) {
	const input = profile.kind === "mp4-input";
	const cleaned = input && profile.layout === "cleaned";
	const parts = walk.children(trak);
	const trackHeader = only(parts, "tkhd");
	const mdia = walk.children(only(parts, "mdia"));
	const mediaHeader = only(mdia, "mdhd");
	const { scale, duration } = header(mediaHeader);
	const handlerBox = only(mdia, "hdlr");
	const handler = fields(handlerBox).latin1(8, 4);
	check(
		handler === "vide" || (handler === "soun" && (!input || profile.audio || profile.extension)),
		input ? "one video track" : `${handler} track`,
	);
	const video = handler === "vide";
	const minf = walk.children(only(mdia, "minf"));
	if (input) {
		if (!cleaned) checkMetadata(walk, parts);
		preparationDates(trackHeader, "tkhd", cleaned);
		preparationDates(mediaHeader, "mdhd", cleaned);
		checkHandler(handlerBox, cleaned);
		if (video) {
			checkVideoHeader(only(minf, "vmhd"));
			check(!minf.some((box) => box.type === "smhd"), "sound media header in video track");
		} else {
			const sound = only(minf, "smhd");
			fullBox(sound);
			check(sound.data.length === 8, "smhd layout");
			check(!minf.some((box) => box.type === "vmhd"), "video media header in sound track");
		}
	}
	const dref = only(walk.children(only(minf, "dinf")), "dref");
	check(fields(dref).u32(0) === 0 && fields(dref).u32(4) === 1, "one data reference");
	const references = walk.children(dref);
	check(
		references.length === 1 && references[0].data.equals(Buffer.from([0, 0, 0, 1])),
		"external media reference",
	);
	const stbl = walk.children(only(minf, "stbl"));
	for (const group of stbl.filter((b) => b.type === "sgpd" || b.type === "sbgp"))
		check(["roll", "prol"].includes(fields(group).latin1(4, 4)), "sample group");
	const { picture, audio, avc, hevc, displayRatio } = sampleEntry(
		walk,
		stbl,
		video,
		profile,
		trackHeader,
	);
	if (input && profile.extension && video) checkDisplayMatrix(trackHeader, "tkhd", "extension");
	if (hevc) {
		checkDisplayMatrix(trackHeader, "tkhd", "HEVC");
		const header = fields(trackHeader);
		const flags = header.u32(0);
		// ISO/IEC 14496-12 §8.3.2.3: Track_enabled and Track_in_movie.
		check((flags & 3) === 3, "HEVC video track flags");
		const width = header.u32(header.length - 8);
		const height = header.u32(header.length - 4);
		check(
			flags & 8 // Track_size_is_aspect_ratio makes the units of the two fields unspecified.
				? width > 0 && width * picture.height === height * picture.width
				: width === picture.width * 0x10000 && height === picture.height * 0x10000,
			"HEVC track display size",
		);
	}
	// The audio bound follows the frame length `esds` declares.
	const bounds = input ? mp4InputSamples : profile.bounds;
	const limit = audio ? bounds.audio(audio.frameLength) : bounds.video;
	const layout = placement(stbl, media, limit, input, input || hevc !== null);
	const { samples } = layout;
	const { durations, offsets } = timing(stbl, samples, limit);
	const presented = presentation(walk, parts, movieScale, { scale, durations, offsets }, input);
	const mediaDuration = durations.reduce((sum, value) => sum + value, 0);
	check(
		mediaDuration === duration ||
			(audio &&
				primingExcluded(
					audio,
					{ scale, duration, durations, offsets },
					movieScale,
					presented.edit,
				)),
		"stts duration differs from mdhd",
	);
	const presentedScale = BigInt(movieScale) * presented.den;
	if (!input) {
		check(
			presented.num > 0n && presented.num <= BigInt(profile.bounds.presented) * presentedScale,
			"presented duration",
		);
	} else if (audio) {
		check(
			presented.num <= BigInt(mp4InputMaximumSeconds) * presentedScale,
			"audio presented duration",
		);
		check(inputAudioFits(mediaDuration, scale, audio), "audio media duration");
	} else {
		// Standard edits without an edit list use the media duration alone.
		if (presented.edit || profile.mini || profile.flash || profile.extension)
			inputDuration(profile, presented.num, presentedScale, "presented duration");
		inputDuration(profile, BigInt(mediaDuration), BigInt(scale), "media duration");
		const frames = BigInt(samples) * BigInt(scale);
		check(
			frames >= 24n * BigInt(mediaDuration) && frames <= 60n * BigInt(mediaDuration),
			"mean frame rate",
		);
	}
	return {
		type: video ? ("video" as const) : ("audio" as const),
		...layout,
		picture,
		audio,
		avc,
		hevc,
		displayRatio,
		presented,
		// The check above proves mdhd equals stts except for exactly one verified
		// D6 priming unit. The M2 per-file tolerance never reduces this count.
		countedMedia: { num: BigInt(duration) * BigInt(movieScale), den: BigInt(scale) },
		mediaSeconds: mediaDuration / scale,
	};
}

/**
 * Check `ftyp` and `moov` (complete boxes) against the file's `mdat` spans, under the job's
 * Save limit in seconds (null for a job queued before limits existed).
 */
export function inspectMovie(
	ftyp: Buffer,
	moov: Buffer,
	media: Span[],
	seconds: number | null,
	frameAllowance?: FrameAllowance,
) {
	return parseMovie(ftyp, moov, media, saveProfile(seconds, frameAllowance)).info;
}

export function parseMovie(ftyp: Buffer, moov: Buffer, media: Span[], profile: VideoProfile) {
	const input = profile.kind === "mp4-input";
	const cleaned = input && profile.layout === "cleaned";
	if (profile.kind === "wide-avc-trial")
		check(
			profile === happyWanPreviewTrial || profile === seedanceProPreviewTrial,
			"preview trial profile",
		);
	if (input && profile.extension !== undefined)
		check(
			!profile.mini &&
				!profile.flash &&
				(profile.extension === "seedance-2-5" || profile.extension === "seedance-2-5-flash"),
			"extension input profile",
		);
	const rules = input
		? cleaned
			? cleanedMovieRules
			: admissionMovieRules
		: profile.kind === "save" && profile.c2Colour
			? c2MovieRules
			: movieRules;
	const walk = boxWalker(rules, input);
	const type = fields(walk.root(ftyp).data);
	check(
		type.length >= 8 && type.length % 4 === 0 && brands.includes(type.latin1(0, 4)),
		"file type",
	);
	if (input)
		for (let at = 8; at < type.length; at += 4)
			check(brands.includes(type.latin1(at, 4)), "compatible file brand");
	const movie = walk.root(moov);
	check(movie.type === "moov", "movie box");
	const parts = walk.children(movie);
	const movieHeader = only(parts, "mvhd");
	const { scale, duration } = header(movieHeader);
	if (input) {
		if (!cleaned) checkMetadata(walk, parts);
		preparationDates(movieHeader, "mvhd", cleaned);
		inputDuration(profile, BigInt(duration), BigInt(scale), "movie duration");
	}
	const traks = parts.filter((b) => b.type === "trak");
	check(
		traks.length >= 1 && traks.length <= (input && !profile.audio && !profile.extension ? 1 : 2),
		input ? "one video track" : "track count",
	);
	const tracks = traks.map((t) => track(walk, t, media, scale, profile));
	const video = tracks.find((t) => t.type === "video");
	const picture = video?.picture;
	check(picture && tracks.filter((t) => t.type === "video").length === 1, "one video track");
	if (video.hevc) checkDisplayMatrix(movieHeader, "mvhd", "HEVC");
	const occupied = tracks.flatMap((t) => t.chunks).sort((a, b) => a.start - b.start);
	check(
		occupied.every((span, i) => !i || span.start >= occupied[i - 1].end),
		"overlapping samples",
	);
	if (cleaned) {
		const [payload] = media;
		check(
			media.length === 1 &&
				occupied[0].start === payload.start &&
				occupied.at(-1)?.end === payload.end &&
				occupied.every((span, i) => !i || span.start === occupied[i - 1].end),
			"unpadded media data",
		);
	}
	// mvhd must equal the longest presented track within one movie tick.
	const longest = tracks.map<Ticks>((t) => t.presented).reduce(longer);
	const gap = BigInt(duration) * longest.den - longest.num;
	check(gap <= longest.den && gap >= -longest.den, "mvhd duration differs from the tracks");
	let counted: ReturnType<typeof exactSeconds> | undefined;
	if (input && (profile.mini || profile.extension)) {
		const ticks = [
			longest,
			{ num: BigInt(duration), den: 1n },
			...tracks.map((t) => t.countedMedia),
		].reduce(longer);
		// Mini checks its aggregate across slots later. M8a has just this one source.
		if (profile.extension) {
			inputDuration(profile, ticks.num, ticks.den * BigInt(scale), "extension source duration");
			checkDisplayMatrix(movieHeader, "mvhd", "extension");
			check(video.displayRatio, "extension display ratio");
		}
		counted = exactSeconds(ticks, scale, longest);
	}
	const extension =
		input && profile.extension && counted && video.displayRatio
			? { model: profile.extension, counted, displayRatio: video.displayRatio }
			: undefined;
	const presentedSeconds = Number(longest.num) / Number(longest.den) / scale;
	// A soundtrack can extend past the picture. Review must cover the whole movie.
	const sound = tracks.find((track) => track.audio)?.presented;
	const pictureSeconds = video.presented.edit
		? video.presented.edit.segment / scale
		: video.mediaSeconds;
	let durationSeconds: number;
	if (!input) durationSeconds = Math.min(presentedSeconds, profile.bounds.presented);
	else if (profile.mini || profile.flash || profile.extension)
		durationSeconds = inputSeconds(longest, scale);
	else if (sound)
		durationSeconds = Math.max(duration / scale, pictureSeconds, inputSeconds(sound, scale));
	else durationSeconds = pictureSeconds;
	return {
		movie,
		tracks,
		ftyp,
		get presentedMilliseconds() {
			// Round up from movie ticks. In floating point, even 2.007 s can exceed 2007 ms.
			const denominator = longest.den * BigInt(scale);
			return Number((longest.num * 1000n + denominator - 1n) / denominator);
		},
		children(box: Box) {
			const rule = rules[box.type];
			if (!rule) return null;
			const skip = "skip" in rule ? rule.skip : 0;
			return {
				skip,
				boxes: walk.children(box).filter((child) => !removableMovieBoxes.has(child.type)),
			};
		},
		info: {
			...picture,
			...(video.hevc && { codec: "hevc-main10" as const, colour: video.hevc.colour }),
			duration: durationSeconds,
			...(input && profile.mini && counted && { miniDuration: counted }),
			...(extension && { extension }),
			tracks: tracks.map(({ type, samples }) => ({ type, samples })),
		},
	};
}

export type ParsedMovie = ReturnType<typeof parseMovie>;
