import type { BigIntStats } from "node:fs";
import { type FileHandle, open, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	type ImageStageProfile,
	isStageGeneration,
	type MediaDescriptor,
	type Mp4Facts,
	type Mp4StageDescriptor,
	type PreparedStageMedia,
	type StagedMediaDescriptor,
	type StageProfile,
	type WavFacts,
} from "../../../shared/media-staging/descriptor";
import { maxMp4SentBytes } from "../../../shared/media-staging/limits";
import {
	ScratchFull,
	type ScratchReservation,
	type ScratchScope,
	scratchRemovals,
} from "./scratch";
import {
	ChangedStage,
	openStageChunks,
	type StageChunks,
	StageError,
	stageChunkBytes,
	stagePathMatches,
	stageReaders,
} from "./stage-readers";

export { StageError };

/** The cleaning setting changed after this copy was prepared (D10). */
export class CleaningChangedError extends Error {
	constructor() {
		super("The cleaning setting changed.");
		this.name = "CleaningChangedError";
	}
}
/** Server record used for Review and claim. The staging reply returns measured facts separately. */
export type StageMode = {
	revision: number;
	rotated: boolean;
	width: number;
	height: number;
	wav?: WavFacts;
	mp4?: Mp4Facts;
};
export type StageScope = { owner: string; session: string; draft: string };
/** The signed-in owner and session. Each staged file carries its own draft. */
export type OwnerScope = Omit<StageScope, "draft">;
type Commit = (
	live: () => boolean,
	durable: (write: () => Promise<boolean>) => Promise<boolean>,
	stages: StageMode[],
) => Promise<boolean>;
/** A dispatcher's private readers, independent of any surviving attachment. */
export type ClaimHandle = {
	/** The first position of a missing or changed claimed copy, before any transfer. */
	check?: (only?: number) => Promise<number | null>;
	/** A streamed copy owns scratch until release, and opens anew on every attempt. */
	stream?(index: number): (() => Promise<StageChunks>) | undefined;
	/** The verified bytes of the stage at `index`, valid until the next call or release. */
	next(index: number): Promise<Uint8Array<ArrayBuffer>>;
	/** Free the buffer, any reservation, and every stage not yet read. */
	release(): Promise<void>;
};
export type PinnedClaim = ClaimHandle & {
	readonly bufferBytes: number;
	/** Drop a cancelled or settled transfer without disturbing other indexes. */
	releaseStage(index: number): Promise<void>;
	/** Reserve the dispatch buffer when the job reaches the front of the line. */
	tryBuffer(): boolean;
	releaseBuffer(): void;
};
type ClaimResult =
	| { held: PinnedClaim }
	/** Indexes whose stages are missing, expired, changed or retired. */
	| { stale: number[] }
	/** The commit refused for its own reasons; every stage stays staged. */
	| { refused: true }
	/** An overlapping claim settled. Check replay before attempting admission again. */
	| { joined: true };
export type StreamedStageMedia<P extends StageProfile> = P &
	StageMode & {
		/** A reservation bound before write. The remux fills in the exact size and MP4 facts during write. */
		size: number;
		/** Write and verify the copy, returning the digest of the intended bytes. */
		write: (file: FileHandle) => Promise<string>;
	};

type Stage = StageMode & {
	streamed: boolean;
	scope: StageScope;
	descriptor: StagedMediaDescriptor;
	path: string;
	expiry: ReturnType<typeof setTimeout>;
	readers: ReturnType<typeof stageReaders>;
	/** The written file's identity, checked again by the dispatcher's own reader. */
	identity: BigIntStats;
	reservation: ScratchReservation;
	/** One reference for the attachment and one per committed dispatch reader. */
	references: number;
	/** Only this numbered copy can share the stage while it is being claimed or pinned. */
	copy?: string;
	boundary?: Promise<boolean>;
	/** The binding of the claim that holds this stage, and when that claim settles. */
	holder?: { binding: string; settled: Promise<void> };
};
export const stageIdleMs = 15 * 60_000;
// Image and WAV staging transport limit. A video stage uses the remux limit.
export const maxStageBytes = 32_000_000;
const same = (a: StageScope, b: StageScope) =>
	a.session === b.session && a.owner === b.owner && a.draft === b.draft;
function matches(a: StagedMediaDescriptor, b: StagedMediaDescriptor) {
	if (a.generation !== b.generation) return false;
	return Object.keys(a).every((k) => k === "deadline" || Reflect.get(a, k) === Reflect.get(b, k));
}

export type StageOptions = {
	now?: () => number;
	/** The clock a preparation deadline is measured on. */
	monotonic?: () => number;
	/** Aggregate in-memory dispatch buffers, separate from the scratch pool. */
	buffers?: number;
	retryDelays?: readonly number[];
	streamed?: ScratchScope;
	writeStreamed?: (
		file: FileHandle,
		write: (file: FileHandle) => Promise<string>,
	) => Promise<string>;
	removeFile?: (path: string) => Promise<void>;
	/** Test seam for the exclusive private write of a new stage file. */
	writeFile?: (path: string, bytes: Uint8Array) => Promise<void>;
	/** Test seam awaited before each chunk of a digest read. */
	pace?: () => Promise<void>;
};

export function createStages(
	scratch: ScratchScope,
	{
		now = Date.now,
		monotonic = () => performance.now(),
		buffers: bufferLimit = 32_000_000,
		retryDelays,
		streamed,
		writeStreamed = (file, write) => write(file),
		removeFile,
		writeFile: writeStage = (path, bytes) => writeFile(path, bytes, { flag: "wx", mode: 0o600 }),
		pace,
	}: StageOptions = {},
) {
	const stages = new Map<string, Stage>();
	const { unlink, sweep } = scratchRemovals(removeFile, retryDelays);
	const writes = new Set<{ scope: StageScope; retired: boolean; revision: number }>();
	// The lowest cleaning revision a stage may have. Only ever raised.
	let cleaningFloor = 0;
	// A lease can expire, be claimed or be invalidated by cleaning. The staging
	// draft's last publication or discard lasts for the authenticated session.
	const drafts = new Map<string, Map<string, number | "discarded">>();
	const draftKey = ({ owner, draft }: StageScope) => `${owner}\n${draft}`;
	const markOf = (scope: StageScope) => drafts.get(scope.session)?.get(draftKey(scope));
	function mark(scope: StageScope, value: number | "discarded") {
		let session = drafts.get(scope.session);
		if (!session) {
			session = new Map();
			drafts.set(scope.session, session);
		}
		session.set(draftKey(scope), value);
	}
	let buffers = 0,
		closed = false,
		tail = Promise.resolve();
	function serialize<T>(work: () => Promise<T>) {
		const result = tail.then(work);
		tail = result.then(
			() => {},
			() => {},
		);
		return result;
	}
	async function releaseFile(stage: Stage) {
		// A failed unlink stays charged in leftovers for the next sweep.
		if (--stage.references === 0) await unlink(stage.path, stage.reservation);
	}
	async function remove(stage: Stage) {
		if (stage.boundary) await stage.boundary.catch(() => false);
		if (!stages.delete(stage.descriptor.handle)) return;
		clearTimeout(stage.expiry);
		try {
			await stage.readers.retire();
		} finally {
			await releaseFile(stage);
		}
	}
	function timer(handle: string, delay = stageIdleMs): ReturnType<typeof setTimeout> {
		const expiry = setTimeout(() => {
			void serialize(async () => {
				const s = stages.get(handle);
				if (!s || s.expiry !== expiry) return;
				const remaining = s.descriptor.deadline - now();
				if (remaining <= 0) await remove(s);
				// The wall clock stepped back: wait out the rest, at most one idle period at a time.
				else s.expiry = timer(handle, Math.min(remaining, stageIdleMs));
			}).catch(() => {});
		}, delay).unref();
		return expiry;
	}
	function live(stage: Stage) {
		return (
			!closed &&
			stage.revision >= cleaningFloor &&
			markOf(stage.scope) !== "discarded" &&
			!stage.readers.signal.aborted &&
			stages.get(stage.descriptor.handle) === stage &&
			stage.descriptor.deadline > now()
		);
	}
	async function findImage(scope: StageScope, handle: string) {
		const stage = stages.get(handle);
		if (!stage?.descriptor.mime.startsWith("image/") || !same(scope, stage.scope)) return null;
		if (!live(stage)) {
			await serialize(() => remove(stage));
			return null;
		}
		return stage;
	}
	async function openReader(stage: Stage) {
		try {
			return await stage.readers.open();
		} catch (error) {
			if (error instanceof ChangedStage) await serialize(() => remove(stage));
			throw error;
		}
	}
	async function read(stage: Stage, bytes?: Uint8Array<ArrayBuffer>) {
		try {
			await verifyDisk(stage.descriptor, stage.readers, bytes);
		} catch (error) {
			if (error instanceof ChangedStage) await serialize(() => remove(stage));
			throw error;
		}
	}
	async function verifyDisk(
		{ size, digest }: Pick<StagedMediaDescriptor, "size" | "digest">,
		readers: ReturnType<typeof stageReaders>,
		bytes?: Uint8Array<ArrayBuffer>,
		check?: () => void,
	) {
		const stream = await openStageChunks(readers, size, digest, pace);
		try {
			const chunk = bytes ?? new Uint8Array(Math.min(stageChunkBytes, size));
			for (let offset = 0; offset < size; offset += stageChunkBytes) {
				check?.();
				await stream.next(bytes ? chunk.subarray(offset, offset + stageChunkBytes) : chunk);
			}
			check?.();
		} finally {
			await stream.close();
		}
	}
	function renew(stage: Stage, deadline: number) {
		clearTimeout(stage.expiry);
		stage.descriptor.deadline = deadline;
		stage.expiry = timer(stage.descriptor.handle);
	}
	async function verifyAndRenew(stage: Stage, current: () => Promise<boolean>) {
		if (!live(stage)) return null;
		try {
			// Hash in chunks outside the writer queue so retirement can interrupt the read.
			await read(stage);
		} catch (error) {
			if (error instanceof ChangedStage || !live(stage)) return null;
			throw error;
		}
		// Privacy may have committed a change while retirement waits for prompt deletion.
		// Keep the database read outside the writer queue and renew without another await.
		if (!(await current())) return null;
		const descriptor = stage.descriptor;
		if (!live(stage) || descriptor.mime !== "video/mp4") return null;
		const deadline = now() + stageIdleMs;
		if (!stagePathMatches(stage.path, stage.identity)) {
			await serialize(() => remove(stage));
			return null;
		}
		renew(stage, deadline);
		return { ...descriptor };
	}
	type Reviewed<D> = { descriptor: D } & StageMode;
	const modeOf = (stage: Stage): StageMode => ({
		revision: stage.revision,
		rotated: stage.rotated,
		width: stage.width,
		height: stage.height,
		...(stage.wav && { wav: { ...stage.wav } }),
		...(stage.mp4 && { mp4: structuredClone(stage.mp4) }),
	});
	const scoped = (scope: OwnerScope, d: Pick<MediaDescriptor, "draft">) => ({
		...scope,
		draft: d.draft,
	});
	/**
	 * Check every stage (live, unchanged, in its own draft and, when given, prepared under
	 * `revision`) before extending any deadline. A stale stage extends
	 * nothing and answers with the indexes to prepare again.
	 */
	function reviewAll<D extends StagedMediaDescriptor>(
		scope: OwnerScope,
		expected: readonly D[],
		revision?: number,
	): Promise<{ reviewed: Reviewed<D>[] } | { stale: number[] }> {
		return serialize(async () => {
			const found = expected.map((d) => {
				const stage = stages.get(d.handle);
				return stage &&
					// Extension leases require a fresh digest and cleaning check.
					!stage.mp4?.extension &&
					same(stage.scope, scoped(scope, d)) &&
					live(stage) &&
					matches(stage.descriptor, d) &&
					(revision === undefined || stage.revision === revision)
					? stage
					: null;
			});
			const stale = found.flatMap((stage, index) => (stage ? [] : [index]));
			if (stale.length) return { stale };
			const deadline = now() + stageIdleMs;
			return {
				reviewed: (found as Stage[]).map((stage) => {
					renew(stage, deadline);
					return { descriptor: { ...stage.descriptor } as D, ...modeOf(stage) };
				}),
			};
		});
	}
	/** One stage's Review: `reviewAll` with that stage, or its current descriptor. */
	async function review<D extends StagedMediaDescriptor>(
		scope: StageScope,
		handle: string,
		expected?: D,
	): Promise<Reviewed<D> | null> {
		const current = stages.get(handle)?.descriptor;
		const descriptor = expected ?? (current as D | undefined);
		if (!descriptor || descriptor.handle !== handle || descriptor.draft !== scope.draft)
			return null;
		const result = await reviewAll(scope, [descriptor]);
		return "reviewed" in result ? result.reviewed[0] : null;
	}
	/**
	 * Claim every stage for one durable job, or none. Every handle is checked and marked
	 * synchronously: identical bindings and claims for the same numbered copy join
	 * an in-flight claim. Other overlapping claims are busy. Every digest
	 * is verified before commit. By default commit consumes the attachments. D2
	 * supplies a server-side batch/file/copy key per descriptor to keep their idle leases.
	 * The waiting line acquires the dispatch buffer separately at grant.
	 */
	async function claimAll(
		scope: OwnerScope,
		descriptors: readonly StagedMediaDescriptor[],
		binding: string,
		commit: Commit,
		options?: {
			retainAttachments: readonly string[];
			/** Descriptor indexes needing new transfers, finalized by the committing transaction. */
			transfers?: ReadonlySet<number>;
		},
	): Promise<ClaimResult> {
		const copies = options?.retainAttachments;
		if (copies && (copies.length !== descriptors.length || descriptors.some((_, i) => !copies[i])))
			throw new StageError("Missing numbered copy.");
		const held = descriptors.map((d) => stages.get(d.handle));
		const valid = (index: number) => {
			const stage = held[index];
			const d = descriptors[index];
			return (
				!!stage &&
				same(stage.scope, scoped(scope, d)) &&
				live(stage) &&
				d.deadline > now() &&
				matches(stage.descriptor, d) &&
				// The digest read precedes the database writes. Fence a later rewrite or
				// path replacement at the final validation of a measured extension.
				(!stage.mp4?.extension || stagePathMatches(stage.path, stage.identity))
			);
		};
		const invalid = () => descriptors.flatMap((_, index) => (valid(index) ? [] : [index]));
		const holders = new Set<Promise<void>>();
		const assignments = new Map<Stage, string>();
		for (const [index, stage] of held.entries()) {
			if (!stage) continue;
			const copy = copies?.[index];
			const occupied = stage.holder || stage.references > 1;
			if (
				(occupied && stage.copy !== copy) ||
				(!copy && stage.holder && stage.holder.binding !== binding) ||
				(assignments.has(stage) && assignments.get(stage) !== copy)
			)
				throw new StageError("Upload busy · nothing sent");
			if (copy) assignments.set(stage, copy);
			if (stage.holder) holders.add(stage.holder.settled);
		}
		if (holders.size) {
			await Promise.all(holders);
			return { joined: true };
		}
		const stale = invalid();
		if (stale.length) return { stale };
		const claimed = held as Stage[];
		const bufferBytes = (stage: Stage) => (stage.streamed ? 0 : stage.descriptor.size);
		if (claimed.some((stage) => bufferBytes(stage) > bufferLimit))
			throw new StageError("Upload busy · nothing sent");
		const settled = Promise.withResolvers<void>();
		const holder = { binding, settled: settled.promise };
		for (const stage of claimed) {
			stage.holder = holder;
			stage.copy = assignments.get(stage);
		}
		let committed = false;
		const readers = new Map<number, ReturnType<typeof stageReaders>>();
		const allValid = () => descriptors.every((_, index) => valid(index));
		const pin = () => {
			committed = true;
			for (const [index, stage] of claimed.entries()) {
				if (options?.transfers && !options.transfers.has(index)) continue;
				readers.set(
					index,
					stageReaders(stage.path, stage.identity, () => {}),
				);
				stage.references++;
				if (copies) continue;
				stages.delete(stage.descriptor.handle);
				clearTimeout(stage.expiry);
			}
		};
		const durable = async (write: () => Promise<boolean>) => {
			if (!allValid() || committed || claimed.some((stage) => stage.boundary)) return false;
			// Called after acquiring the database connection. No stage-store mutex
			// is held while the transaction waits on the storage engine.
			const boundary = Promise.resolve()
				.then(write)
				.then((won) => {
					// Pin before any remover waiting on the boundary resumes.
					if (won) pin();
					return won;
				});
			for (const stage of claimed) stage.boundary = boundary;
			try {
				return await boundary;
			} finally {
				for (const stage of claimed) stage.boundary = undefined;
			}
		};
		try {
			for (const stage of claimed) {
				await read(stage);
				if (!allValid()) return { stale: invalid() };
			}
			const success = await commit(allValid, durable, claimed.map(modeOf));
			if (!committed && success && allValid()) pin();
			if (!committed) {
				const after = invalid();
				return after.length ? { stale: after } : { refused: true };
			}
		} catch (error) {
			if (!committed) {
				// A changed, missing or expired stage names its positions.
				const stale = invalid();
				if (stale.length && error instanceof StageError) return { stale };
				const aborted = claimed.some((stage) => stage.readers.signal.aborted);
				if (aborted && !(error instanceof ChangedStage)) return { stale };
			} else {
				// The transaction won but the caller never received the dispatch handle.
				await Promise.all([...readers.keys()].map(drop));
			}
			throw error;
		} finally {
			for (const stage of claimed) if (stage.holder === holder) stage.holder = undefined;
			settled.resolve();
			if (committed && !copies) {
				await Promise.all(
					[...new Set(claimed)].map(async (stage) => {
						await stage.readers.retire();
						await releaseFile(stage);
					}),
				);
			}
		}
		const transfers = () => (copies ? readers.keys() : claimed.keys());
		const required = () => Math.max(0, ...Array.from(transfers(), (i) => bufferBytes(claimed[i])));
		let bytes: Uint8Array<ArrayBuffer> | undefined;
		const tryBuffer = () => {
			if (released) return false;
			const size = required();
			if (!size || bytes) return true;
			if (buffers + size > bufferLimit) return false;
			bytes = new Uint8Array(size);
			buffers += size;
			return true;
		};
		let released = false;
		function releaseBuffer() {
			if (!bytes) return;
			buffers -= bytes.length;
			bytes.buffer.transfer(0);
			bytes = undefined;
		}
		async function drop(index: number) {
			const reader = readers.get(index);
			if (!reader) return;
			readers.delete(index);
			await reader.retire();
			const stage = claimed[index];
			await releaseFile(stage);
			if (copies && stages.has(stage.descriptor.handle) && !live(stage))
				await serialize(() => remove(stage));
		}
		return {
			held: {
				get bufferBytes() {
					return required();
				},
				tryBuffer,
				releaseBuffer,
				releaseStage: drop,
				async check(only?: number) {
					if (released && claimed.length) return 0;
					for (const index of only === undefined ? transfers() : [only]) {
						const reader = readers.get(index);
						const stage = claimed[index];
						const descriptor = descriptors[index];
						if (
							!reader ||
							!same(stage.scope, scoped(scope, descriptor)) ||
							stage.descriptor.digest !== descriptor.digest
						)
							return index;
						try {
							await verifyDisk(stage.descriptor, reader);
						} catch {
							// A cancelled reservation can leave the set during its read.
							if (copies && only === undefined && !released && !readers.has(index)) continue;
							return index;
						}
					}
					return null;
				},
				stream(index) {
					const reader = readers.get(index);
					if (!reader || !claimed[index].streamed) return undefined;
					const { size, digest } = claimed[index].descriptor;
					return () => openStageChunks(reader, size, digest, pace);
				},
				async next(index) {
					const d = descriptors[index];
					if (released || !d) throw new StageError("Claim released.");
					if (!bytes || claimed[index].streamed) throw new StageError("Claim buffer unavailable.");
					const view = bytes.subarray(0, d.size);
					const reader = readers.get(index);
					if (!reader || reader.signal.aborted) throw new StageError("Stage already read.");
					try {
						await verifyDisk(claimed[index].descriptor, reader, view);
						return view;
					} finally {
						// A numbered transfer retains its pin through settlement, including retries.
						if (copies) await reader.retire();
						else await drop(index);
					}
				},
				async release() {
					released = true;
					releaseBuffer();
					await Promise.all([...readers.keys()].map(drop));
				},
			},
		};
	}
	type PutOptions = {
		generation?: number;
		valid?: () => Promise<boolean>;
		/** The preparation's request, shutdown and timer. Nothing is written or published once it aborts. */
		signal?: AbortSignal;
		/** The preparation's monotonic deadline, checked even when its timer has not fired yet. */
		deadline?: number;
	};
	function put<P extends ImageStageProfile>(
		scope: StageScope,
		media: PreparedStageMedia<P>,
		options?: PutOptions,
	): Promise<MediaDescriptor<P>>;
	function put<P extends StageProfile>(
		scope: StageScope,
		media: StreamedStageMedia<P>,
		options?: PutOptions,
	): Promise<MediaDescriptor<P>>;
	function put(
		scope: StageScope,
		media: PreparedStageMedia | StreamedStageMedia<StageProfile>,
		{ generation, valid = async () => true, signal, deadline = Infinity }: PutOptions = {},
	) {
		const write = { scope: { ...scope }, retired: false, revision: media.revision };
		// A flip is checked first, so close, abort, deadline and retirement keep their own error.
		const stopped = () => {
			if (write.revision < cleaningFloor) throw new CleaningChangedError();
			return closed || write.retired || !!signal?.aborted || monotonic() >= deadline;
		};
		writes.add(write);
		return serialize(async () => {
			// Check inside the writer queue so two requests cannot publish the same
			// generation. Legacy requests may never replace a numbered stage.
			const previous = markOf(scope);
			if (
				previous === "discarded" ||
				(generation === undefined
					? previous !== undefined
					: !isStageGeneration(generation) || generation <= (previous ?? 0))
			)
				throw new StageError("Stage unavailable.");
			if (stopped() || !(await valid())) throw new StageError("Stage unavailable.");
			await sweep();
			for (const s of stages.values()) if (!live(s)) await remove(s);
			const { size: upperBound } = media;
			const disk = "write" in media;
			const pool = disk ? streamed : scratch;
			if (!pool) throw new StageError("Stage unavailable.");
			const profile: StageProfile =
				media.mime === "image/jpeg"
					? { mime: media.mime, transform: media.transform }
					: { mime: media.mime, transform: media.transform };
			const limit = media.mime === "video/mp4" ? maxMp4SentBytes : maxStageBytes;
			if ((!disk && media.bytes.length !== upperBound) || !upperBound || upperBound > limit)
				throw new ChangedStage();
			// Checked again with no await before reserving and starting the write.
			if (stopped()) throw new StageError("Stage unavailable.");
			let reservation: ScratchReservation;
			try {
				// Reserve before writing so a full pool leaves no partial file.
				reservation = pool.reserve(upperBound);
			} catch (error) {
				if (error instanceof ScratchFull) throw new StageError(error.message);
				throw error;
			}
			const handle = crypto.randomUUID();
			const path = join(pool.directory, handle);
			let ownsPath = false;
			try {
				let digest: string;
				let info: BigIntStats;
				if (disk) {
					const file = await open(path, "wx+", 0o600);
					ownsPath = true;
					try {
						digest = await writeStreamed(file, media.write);
						info = await file.stat({ bigint: true });
					} finally {
						await file.close();
					}
				} else {
					ownsPath = true;
					await writeStage(path, media.bytes);
					info = await stat(path, { bigint: true });
					digest = media.digest;
				}
				const { size } = media;
				const descriptor = {
					...profile,
					digest,
					size,
					handle,
					draft: scope.draft,
					...(generation !== undefined && { generation }),
					deadline: now() + stageIdleMs,
				} satisfies StagedMediaDescriptor;
				if (disk) {
					if (
						(media.mime === "audio/wav" && !media.wav) ||
						(media.mime === "video/mp4" && !media.mp4) ||
						size > upperBound ||
						size < 1 ||
						info.size !== BigInt(size)
					)
						throw new ChangedStage();
					const readers = stageReaders(path, info, () => {});
					try {
						await verifyDisk(descriptor, readers, undefined, () => {
							if (stopped()) throw new StageError("Stage unavailable.");
						});
					} finally {
						await readers.retire();
					}
				}
				reservation.commit(size);
				if (stopped() || !(await valid())) throw new StageError("Stage unavailable.");
				for (const s of stages.values()) if (same(s.scope, scope)) await remove(s);
				// Checked again with no await before publishing.
				if (stopped()) throw new StageError("Stage unavailable.");
				stages.set(handle, {
					references: 1,
					streamed: disk,
					scope: { ...scope },
					descriptor,
					path,
					reservation,
					revision: media.revision,
					rotated: media.rotated,
					width: media.width,
					height: media.height,
					wav: media.wav,
					mp4: disk && media.mp4 ? structuredClone(media.mp4) : undefined,
					identity: info,
					readers: stageReaders(path, info, () => {
						const current = stages.get(handle);
						if (current) void serialize(() => remove(current)).catch(() => {});
					}),
					expiry: timer(handle),
				});
				if (generation !== undefined) mark(scope, generation);
				return { ...descriptor };
			} catch (error) {
				if (ownsPath) await unlink(path, reservation);
				else reservation.release();
				if (error instanceof Error && "code" in error && error.code === "ENOSPC")
					throw new StageError(new ScratchFull().message);
				throw error;
			}
		}).finally(() => writes.delete(write));
	}
	/**
	 * Retire every copy prepared before cleaning revision `revision`. Older readers stop
	 * at once; their files are removed in order. Writes in flight fail at publication.
	 */
	function retireAll(revision: number) {
		cleaningFloor = Math.max(cleaningFloor, revision);
		const floor = cleaningFloor;
		for (const stage of stages.values()) if (stage.revision < floor) stage.readers.abort();
		return serialize(async () => {
			for (const stage of stages.values()) if (stage.revision < floor) await remove(stage);
		});
	}
	function retireSessions(digests: ReadonlySet<string>) {
		for (const digest of digests) drafts.delete(digest);
		for (const write of writes) if (digests.has(write.scope.session)) write.retired = true;
		for (const stage of stages.values())
			if (digests.has(stage.scope.session)) stage.readers.abort();
		return serialize(async () => {
			for (const stage of stages.values())
				if (digests.has(stage.scope.session)) await remove(stage);
		});
	}
	return {
		retireSessions(digests: ReadonlySet<string>) {
			void retireSessions(digests).catch(() => {});
		},
		/** Bytes currently reserved for dispatch buffers. */
		get buffered() {
			return buffers;
		},
		put,
		review,
		reviewAll,
		/** Inspect the facts without renewing. Verification stays bound to this exact stage. */
		inspectExtension(scope: StageScope, expected: Mp4StageDescriptor) {
			const stage = stages.get(expected.handle);
			if (
				!stage?.mp4?.extension ||
				!same(stage.scope, scope) ||
				!live(stage) ||
				!matches(stage.descriptor, expected)
			)
				return null;
			return {
				...modeOf(stage),
				verifyAndRenew: (current: () => Promise<boolean>) => verifyAndRenew(stage, current),
			};
		},
		retireAll,
		async openPreview(scope: StageScope, handle: string) {
			const stage = await findImage(scope, handle);
			if (!stage) return null;
			const reader = await openReader(stage);
			if (!live(stage)) {
				await reader.close();
				return null;
			}
			return {
				handle: reader,
				size: stage.descriptor.size,
				mime: stage.descriptor.mime,
				signal: stage.readers.signal,
			};
		},
		async preview(scope: StageScope, handle: string) {
			const stage = await findImage(scope, handle);
			if (!stage) return null;
			const bytes = new Uint8Array(stage.descriptor.size);
			await read(stage, bytes);
			return { bytes, mime: stage.descriptor.mime };
		},
		claimAll,
		/**
		 * Remove every copy of this draft, including one a request the browser
		 * abandoned has just written, and refuse later writes to the draft.
		 */
		discardDraft(scope: StageScope) {
			if (!closed) mark(scope, "discarded");
			for (const write of writes) if (same(write.scope, scope)) write.retired = true;
			return serialize(async () => {
				for (const stage of stages.values()) if (same(stage.scope, scope)) await remove(stage);
			});
		},
		revoke(session: string) {
			return retireSessions(new Set([session]));
		},
		close() {
			closed = true;
			drafts.clear();
			// Stop open previews now rather than after queued writes and unlink retries.
			for (const stage of stages.values()) stage.readers.abort();
			return serialize(async () => {
				for (const s of stages.values()) await remove(s);
				await sweep();
			});
		},
	};
}
export type FileStages = ReturnType<typeof createStages>;
