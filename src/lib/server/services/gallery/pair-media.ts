import { constants, fstatSync } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { galleryImageLimits, standardProfile } from "../../../shared/gallery/limits";
import { type RuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";
import { checkMember, memberStat, memberStatSync } from "./file-integrity";
import { type PairRead, pairReader, pairSource, type SeedanceOriginals } from "./pair-delivery";
import type { createSlots } from "./slots";
import { encodeThumbnail } from "./thumbnail";
import type { VideoGuard } from "./video-response";

type Scope = { offlinePair: PairRead } | SeedanceOriginals;
type Source = NonNullable<Awaited<ReturnType<typeof pairSource>>>;
type Slots = ReturnType<typeof createSlots>;
type BeforeBuffer = (signal: AbortSignal) => Promise<unknown> | undefined;

function validRequest(id: string, revision: string, head: boolean, request: AbortSignal) {
	return (
		typeof id === "string" &&
		typeof head === "boolean" &&
		request instanceof AbortSignal &&
		typeof revision === "string" &&
		/^[a-f0-9]{32}$/.test(revision)
	);
}

// The same verified JPEG supplies detail and the grid. Keep the publication
// pinned through rendering, without holding the installation lock during decode.
async function frameBytes(
	source: Source,
	signal: AbortSignal,
	enabled: () => boolean,
	beforeBuffer: BeforeBuffer,
	verification?: Slots,
) {
	if (!enabled()) return null;
	const checked = await checkMember(
		source.path,
		{ size: source.size, digest: source.digest, acceptIdentity: source.matches },
		galleryImageLimits.bytes,
		true,
		signal,
		undefined,
		() => beforeBuffer(signal),
	);
	if (!enabled()) return null;
	if (!checked?.bytes) return "mismatch";
	const original = checked.bytes;
	const bytes = verification
		? await verification.run(signal, async () =>
				enabled() ? encodeThumbnail(original, standardProfile) : null,
			)
		: original;
	if (!bytes || !enabled()) return null;
	return source.delivery.publish(true, async () => {
		const stat = source.seedance ? memberStatSync(source.path) : await memberStat(source.path);
		if (!enabled()) return null;
		return stat?.isFile() && source.matches(stat) ? bytes : ("mismatch" as const);
	});
}

function verifiedReader(
	installation: RuntimeInstallation,
	scope: Scope,
	id: string,
	position: number,
	revision: string,
	signal: AbortSignal,
) {
	const seedance = "seedance" in scope;
	const access = seedance ? scope.seedance : scope.offlinePair;
	const enabled = () => !signal.aborted && access.enabled();
	const lookup = () =>
		pairSource(
			installation,
			id,
			{ position, revision },
			signal,
			access,
			seedance ? "seedance-verified" : "verified",
			seedance ? scope.lost : undefined,
		);
	return { enabled, lookup };
}

export function pairThumbnail(
	installation: RuntimeInstallation,
	scope: Scope,
	reads: Slots,
	thumbnails: Slots,
	verification: Slots,
	beforeBuffer: BeforeBuffer,
) {
	const { closing } = runtimeEntry(installation);
	return async (
		id: string,
		revision: string,
		head: boolean,
		request: AbortSignal,
		retained?: string | null,
	): Promise<{ revision: string; bytes?: Uint8Array<ArrayBuffer> } | null> => {
		if (!validRequest(id, revision, head, request) || (retained != null && retained !== revision))
			return null;
		using reader = pairReader(installation, id, request);
		const { signal } = reader;
		const { enabled, lookup } = verifiedReader(installation, scope, id, 2, revision, signal);
		try {
			if (!enabled()) return null;
			if (head || retained === revision) {
				const source = await lookup();
				if (!source || !enabled()) return null;
				const opened = await openDescriptor(source, reader, enabled, true);
				return opened && enabled() ? { revision } : null;
			}
			const result = await thumbnails.run(signal, async () => {
				const source = await lookup();
				if (!source) return null;
				const bytes = await reads.run(signal, () =>
					frameBytes(source, signal, enabled, beforeBuffer, verification),
				);
				return bytes === "mismatch" ? { recheck: source.recheck } : { bytes };
			});
			if (!result || !enabled()) return null;
			// A mismatched source gets one fresh inspection outside both permits.
			if (result.recheck) return await result.recheck();
			return result.bytes ? { revision, bytes: result.bytes } : null;
		} catch (error) {
			// The joint removal fence withdraws the publication even for queued readers.
			if (signal.aborted) return null;
			throw error;
		} finally {
			request.throwIfAborted();
			closing.signal.throwIfAborted();
		}
	};
}

// Fixture-only playback, separate from the inert original attachment.
export async function openPairMedia(
	installation: RuntimeInstallation,
	reads: Slots,
	scope: Scope,
	id: string,
	position: number,
	revision: string,
	head: boolean,
	request: AbortSignal,
	beforeBuffer: BeforeBuffer,
) {
	if (!validRequest(id, revision, head, request)) return null;
	using reader = pairReader(installation, id, request);
	const { signal } = reader;
	const { enabled, lookup } = verifiedReader(installation, scope, id, position, revision, signal);
	signal.throwIfAborted();
	const source = await lookup();
	signal.throwIfAborted();
	if (!source || !enabled()) return null;
	if (position !== 2 || head) return await openDescriptor(source, reader, enabled, head);
	const { delivery, size, recheck } = source;
	let mismatch = false;
	const mime = "image/jpeg" as const;
	const release = await reads.take(signal);
	let handed = false;
	try {
		const bytes = await frameBytes(source, signal, enabled, beforeBuffer);
		if (bytes === "mismatch") {
			mismatch = true;
			return null;
		}
		if (!bytes || !enabled()) return null;
		handed = true;
		return {
			kind: "image" as const,
			image: {
				mime,
				size,
				bytes,
				release: reader.handoff(release),
			},
			guard: {
				enabled,
				signal,
				async release(last: boolean, enqueue: () => void) {
					const sent = await delivery.publish(last, async () => {
						enqueue();
						return true;
					});
					if (!sent) throw Error("Saved file unavailable.");
				},
			},
		};
	} finally {
		if (!handed) release();
		if (mismatch && enabled()) await recheck();
		signal.throwIfAborted();
	}
}

// Both HEAD and a retained thumbnail check the open descriptor and the current path.
async function openDescriptor(
	source: Source,
	reader: ReturnType<typeof pairReader>,
	enabled: () => boolean,
	head: boolean,
) {
	const { signal } = reader;
	const { delivery, path, size, digest, matches, recheck } = source;
	let mismatch = false;
	// Keep the Seedance descriptor, path and enqueue in the same turn.
	async function intact(file: FileHandle, enqueue?: () => void) {
		if (!enabled()) return false;
		const descriptor = source.seedance
			? fstatSync(file.fd, { bigint: true })
			: await file.stat({ bigint: true });
		const stat = source.seedance ? memberStatSync(path) : await memberStat(path);
		if (!enabled()) return false;
		if (!stat?.isFile() || !matches(stat) || !descriptor.isFile() || !matches(descriptor)) {
			mismatch = true;
			return false;
		}
		enqueue?.();
		return true;
	}
	let file: FileHandle | undefined;
	let handed = false;
	try {
		const stat = await memberStat(path);
		if (!enabled()) return null;
		if (!stat?.isFile() || !matches(stat)) {
			mismatch = true;
			return null;
		}
		try {
			file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		} catch (error) {
			if ((await memberStat(path))?.isFile()) throw error;
			mismatch = true;
			return null;
		}
		const handle = file;
		if (!(await delivery.publish(true, () => intact(handle))) || !enabled()) return null;
		if (delivery.handle.position === 2)
			return {
				kind: "head" as const,
				image: { mime: "image/jpeg" as const, size },
				guard: { enabled, signal },
			};
		const guard: VideoGuard = {
			leave: reader.handoff(),
			enabled,
			signal,
			async release(last, enqueue) {
				const send = () => intact(handle, enqueue);
				if (!(await delivery.publish(last, send))) throw Error("Saved file unavailable.");
			},
			async reinspect(corrupt) {
				if ((corrupt || mismatch) && enabled()) await recheck();
			},
		};
		handed = true;
		return { kind: "video" as const, video: { handle, size, digest }, guard };
	} finally {
		if (!handed) await file?.close();
		if (!head && mismatch && enabled()) await recheck();
		signal.throwIfAborted();
	}
}
