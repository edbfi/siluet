import { createHash } from "node:crypto";
import sharp from "sharp";
import { briaGifQualified } from "../../../shared/image-studio/bria-gif";
import type { qwenWebpProfile } from "../../../shared/image-studio/local-webp";
import type { CleaningSetting } from "../../../shared/media-staging/cleaning";
import type { PreparedStageMedia, WavStageProfile } from "../../../shared/media-staging/descriptor";
import { maxLocalWebpBytes } from "../../../shared/media-staging/limits";
import { mediaCleaning } from "../../db/media-cleaning";
import { type RuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";
import { BodyLimitError, readBounded } from "../../http/read-bounded";
import { prepareGif } from "./gif";
import { cleanJpeg, JpegCleanupError } from "./jpeg";
import { type VerifiedOriginal, verifyOriginal } from "./original";
import { cleanPng, PngCleanupError } from "./png";
import { failure, maxPreparationBytes, mediaMime, PreparationError } from "./preparation-bytes";
import { maxWavAttachedBytes, prepareWav, WavPreparationError } from "./wav";
import { readWavAttachment } from "./wav-attachment";
import { prepareWebp } from "./webp";

// libvips' operation cache would retain decoded pixels between requests. Disable it
// for the whole server process, which also covers Gallery verification.
// https://sharp.pixelplumbing.com/api-utility/#cache
sharp.cache(false);

export { PreparationError };
export type PreparedMedia = PreparedStageMedia;

export const preparationMs = 30_000;

/** What stops a preparation: its request, shutdown and timer, and its monotonic deadline. */
export type PreparationStop = { signal: AbortSignal; deadline: number };

export type Cleaners = {
	jpeg: (
		bytes: Uint8Array,
		options: { signal: AbortSignal },
	) => Promise<{ bytes: Uint8Array; transform: "none" | "reencoded-rotation" }>;
	png: (bytes: Uint8Array, options: { signal: AbortSignal }) => Promise<Uint8Array>;
	/** Verifies a file sent unchanged because the owner turned cleaning off (D10). */
	original: (bytes: Uint8Array, options: { signal: AbortSignal }) => Promise<VerifiedOriginal>;
};
const qualified: Cleaners = { jpeg: cleanJpeg, png: cleanPng, original: verifyOriginal };

/**
 * Take the installation's one preparation slot or refuse with "busy". The slot is
 * recorded in the process registry entry, so a reloaded module sees it, and is
 * released only after every tracked promise has settled.
 */
export function acquirePreparation(installation: RuntimeInstallation) {
	const entry = runtimeEntry(installation);
	if (entry.preparation) throw failure("busy");
	const work = new Set<Promise<unknown>>();
	const settled = Promise.withResolvers<void>();
	const slot = { settled: settled.promise };
	entry.preparation = slot;
	let released = false;
	return {
		/** Keep the slot until this promise settles, even if its caller stops waiting. */
		track<T>(promise: Promise<T>) {
			work.add(promise);
			return promise;
		},
		release() {
			if (released) return;
			released = true;
			void Promise.allSettled(work).then(() => {
				if (entry.preparation === slot) entry.preparation = undefined;
				settled.resolve();
			});
		},
		[Symbol.dispose]() {
			this.release();
		},
	};
}

// Stages need bytes that own their whole ArrayBuffer. Copy only a pooled or partial view.
function exact(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
	const { buffer, byteOffset, byteLength } = bytes;
	return buffer instanceof ArrayBuffer && byteOffset === 0 && byteLength === buffer.byteLength
		? new Uint8Array(buffer)
		: new Uint8Array(bytes);
}

/**
 * The staged bytes' pixel size as a viewer shows them: header dimensions, swapped when
 * the file declares a quarter turn (EXIF orientation 5–8). A cleaned copy is upright.
 * https://sharp.pixelplumbing.com/api-input/#metadata
 */
async function orientedSize(bytes: Uint8Array) {
	const { width, height, orientation = 1 } = await sharp(bytes).metadata();
	if (!width || !height) throw failure("failed");
	return orientation >= 5 && orientation <= 8
		? { width: height, height: width }
		: { width, height };
}

function refusal(error: unknown) {
	if (error instanceof JpegCleanupError && error.code !== "cancelled")
		return new PreparationError("declined", [error.message, error.advice]);
	if (error instanceof PngCleanupError && error.code !== "cancelled")
		return new PreparationError("declined", [error.message, error.guidance]);
	return error instanceof PreparationError ? error : failure("failed");
}

type Source = Uint8Array | ReadableStream<Uint8Array>;
type NoteSetting = (setting: CleaningSetting) => void;

function imageMime(input: Uint8Array) {
	const mime = mediaMime(input);
	return mime === "audio/wav" ? undefined : mime;
}

function createPreparationSlot(
	installation: RuntimeInstallation,
	{
		shutdown,
		deadlineMs = preparationMs,
		monotonic = () => performance.now(),
		readCleaning = mediaCleaning(installation).read,
	}: {
		shutdown?: AbortSignal;
		deadlineMs?: number;
		monotonic?: () => number;
		/** The setting in force at admission decides the mode. A failed read refuses. */
		readCleaning?: () => Promise<CleaningSetting>;
	} = {},
) {
	/**
	 * Read, clean and verify one file, then hand it to `commit` (the stage write)
	 * while still holding the slot. The deadline starts at admission. `commit`
	 * receives the request, shutdown and timer as one signal plus the monotonic
	 * deadline, and must not write or publish once either stops it. The slot
	 * waits for the write and any rollback.
	 */
	return async function prepare<T, M>(
		source: Source,
		signal: AbortSignal,
		commit: (media: M, stop: PreparationStop) => Promise<T>,
		profile: {
			limit: number;
			read?: (stop: PreparationStop) => Promise<Uint8Array>;
			received?: (input: Uint8Array) => void;
			process: (
				input: Uint8Array,
				cleaning: CleaningSetting,
				stop: PreparationStop,
				check: () => void,
			) => Promise<M>;
			failed: (error: unknown) => Error;
			stop: (code: "timeout" | "cancelled" | "busy" | "limit" | "failed") => Error;
		},
		/** Called with the setting this preparation was admitted under, once it is read. */
		noted?: NoteSetting,
	): Promise<T> {
		const deadline = monotonic() + deadlineMs;
		const timeout = new AbortController();
		const stopped = AbortSignal.any(
			shutdown ? [signal, shutdown, timeout.signal] : [signal, timeout.signal],
		);
		const check = () => {
			if (timeout.signal.aborted || monotonic() >= deadline) throw profile.stop("timeout");
			if (signal.aborted || shutdown?.aborted) throw profile.stop("cancelled");
		};
		const cancelSource = () => {
			if (source instanceof ReadableStream && !source.locked) void source.cancel().catch(() => {});
		};
		let slot: ReturnType<typeof acquirePreparation>;
		try {
			check();
			slot = acquirePreparation(installation);
		} catch (error) {
			cancelSource();
			check();
			throw profile.stop(
				error instanceof PreparationError && error.code === "busy" ? "busy" : "failed",
			);
		}
		const timer = setTimeout(() => timeout.abort(), deadlineMs);
		// Reject promptly on abort. The slot still waits for the tracked work.
		const interrupted = new Promise<never>((_, reject) => {
			stopped.addEventListener("abort", () => reject(new Error("stopped")), { once: true });
		});
		interrupted.catch(() => {});
		const race = <V>(work: Promise<V>) => Promise.race([slot.track(work), interrupted]);
		let committing = false;
		try {
			const stop = { signal: stopped, deadline };
			const input =
				source instanceof Uint8Array
					? source
					: // A cancelled body read holds no native work, so it need not hold the slot.
						await Promise.race([
							profile.read?.(stop) ??
								readBounded(source, profile.limit, check, stopped).catch((error) => {
									throw error instanceof BodyLimitError ? profile.stop("limit") : error;
								}),
							interrupted,
						]);
			check();
			if (input.byteLength > profile.limit) throw profile.stop("limit");
			profile.received?.(input);
			// The setting in force once the body arrives decides the mode for this preparation.
			const cleaning = await race(readCleaning()).catch((error) => {
				throw stopped.aborted ? error : profile.stop("failed");
			});
			check();
			noted?.(cleaning);
			const media = await race(profile.process(input, cleaning, stop, check));
			check();
			committing = true;
			return await slot.track(commit(media, stop));
		} catch (error) {
			cancelSource();
			check();
			if (committing) throw error;
			throw profile.failed(error);
		} finally {
			clearTimeout(timer);
			slot.release();
		}
	};
}
type SlotOptions = NonNullable<Parameters<typeof createPreparationSlot>[1]>;

export function createMediaPreparation(
	installation: RuntimeInstallation,
	{
		cleaners = qualified,
		allowGif = briaGifQualified,
		...options
	}: SlotOptions & {
		cleaners?: Cleaners;
		/** Explicit override for in-process offline resource measurements. */
		allowGif?: boolean;
	} = {},
) {
	const prepare = createPreparationSlot(installation, options);
	return <T>(
		source: Source,
		signal: AbortSignal,
		commit: (media: PreparedMedia, stop: PreparationStop) => Promise<T>,
		noted?: NoteSetting,
		profile?: typeof qwenWebpProfile,
	) =>
		prepare(
			source,
			signal,
			commit,
			{
				limit: profile ? maxLocalWebpBytes : maxPreparationBytes,
				received(input) {
					const mime = imageMime(input);
					if (profile && mime !== "image/webp")
						throw new PreparationError("format", [
							"Unsupported image format.",
							"Choose a still SDR WebP.",
						]);
					if (!mime || (mime === "image/gif" && !allowGif)) throw failure("format");
				},
				stop: (code) =>
					profile && code === "limit"
						? new PreparationError("limit", [
								"The WebP exceeds 10 MB.",
								"Export a smaller still SDR WebP.",
							])
						: failure(code),
				failed: refusal,
				async process(input, cleaning, { signal }, check) {
					const mime = imageMime(input);
					if (!mime) throw failure("format");
					const still =
						mime === "image/webp"
							? await prepareWebp(input, { clean: cleaning.enabled, signal, profile })
							: mime === "image/gif"
								? await prepareGif(input, { clean: cleaning.enabled, signal, check })
								: null;
					const cleaned =
						still ??
						(!cleaning.enabled
							? await cleaners.original(input, { signal })
							: mime === "image/jpeg"
								? { ...(await cleaners.jpeg(input, { signal })), rotated: false }
								: {
										bytes: await cleaners.png(input, { signal }),
										transform: "none" as const,
										rotated: false,
									});
					check();
					const bytes = exact(cleaned.bytes);
					if (mediaMime(bytes) !== mime) throw failure("failed");
					const digest = createHash("sha256").update(bytes).digest("hex");
					const { width, height } = still ?? (await orientedSize(bytes));
					const common = {
						bytes,
						digest,
						size: bytes.length,
						revision: cleaning.revision,
						rotated: cleaned.rotated,
						width,
						height,
					};
					const media: PreparedMedia =
						mime === "image/jpeg"
							? { ...common, mime, transform: cleaned.transform }
							: {
									...common,
									mime,
									transform: cleaned.transform === "original" ? "original" : "none",
								};
					return media;
				},
			},
			noted,
		);
}

export type PreparedWav = PreparedStageMedia<WavStageProfile>;

export function createWavPreparation(installation: RuntimeInstallation, options?: SlotOptions) {
	const prepare = createPreparationSlot(installation, options);
	return <T>(
		source: ReadableStream<Uint8Array<ArrayBuffer>>,
		signal: AbortSignal,
		commit: (media: PreparedWav, stop: PreparationStop) => Promise<T>,
		received: () => void,
		headers: Headers,
		noted?: NoteSetting,
	) =>
		prepare(
			source,
			signal,
			commit,
			{
				limit: maxWavAttachedBytes,
				read: (stop) => readWavAttachment({ body: source, headers }, stop),
				received(input) {
					received();
					if (mediaMime(input) !== "audio/wav") throw new WavPreparationError("format");
				},
				stop: (code) => new WavPreparationError(code === "limit" ? "attached-size" : code),
				failed: (error) =>
					error instanceof WavPreparationError ? error : new WavPreparationError("failed"),
				async process(input, cleaning, stop) {
					const {
						duration,
						sampleRate,
						bitsPerSample,
						channels,
						bytes,
						digest,
						size,
						mime,
						transform,
					} = prepareWav(exact(input), { ...stop, clean: cleaning.enabled });
					return {
						bytes,
						digest,
						size,
						mime,
						transform,
						revision: cleaning.revision,
						wav: { duration, sampleRate, bitsPerSample, channels },
						rotated: false,
						width: 0,
						height: 0,
					};
				},
			},
			noted,
		);
}

export type MediaPreparation = ReturnType<typeof createMediaPreparation>;
