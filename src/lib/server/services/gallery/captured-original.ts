import { originalFileName } from "../../../shared/gallery/file-name";
import { deliverCurrent } from "../../db/gallery-delivery";
import { originalRecords } from "../../db/gallery-original";
import type { RuntimeInstallation } from "../../db/runtime-installation";
import { mediaHeaders } from "../../http/security-headers";
import { isSharedOriginal } from "../queue/review-signature";
import { checkMember, fileIdentity, memberStat } from "./file-integrity";
import { imageIdleMs } from "./image-response";
import { originalStorage } from "./original-storage";
import { type PairRead, pairReader, pairSource, type SeedanceOriginals } from "./pair-delivery";
import type { createSlots } from "./slots";

export type CaptureRef = { position: number; revision: string };

export function captureRef(id: string, ref: CaptureRef, seedance = false) {
	if (typeof id !== "string" || !ref || typeof ref !== "object") return;
	const { position, revision } = ref;
	if (
		!Number.isSafeInteger(position) ||
		position < 1 ||
		(seedance && (position > 2 || !isSharedOriginal(id))) ||
		typeof revision !== "string" ||
		!/^[a-f0-9]{32}$/.test(revision)
	)
		return;
	return { position, revision };
}

export async function capturedSource(
	installation: RuntimeInstallation,
	id: string,
	ref: CaptureRef,
	signal: AbortSignal,
	scope: { offlinePair?: PairRead } | SeedanceOriginals,
) {
	signal.throwIfAborted();
	if ("seedance" in scope)
		return pairSource(
			installation,
			id,
			ref,
			signal,
			scope.seedance,
			"seedance-original",
			scope.lost,
		);
	const { offlinePair } = scope;
	const storage = originalStorage(installation);
	const recheck = () => storage.get(id, ref.position, signal, ref.revision);
	const row = await recheck();
	if (!row && offlinePair) return pairSource(installation, id, ref, signal, offlinePair);
	if (!row?.available) return null;
	return {
		...row,
		name: originalFileName(id, row.position),
		recheck,
		unavailable: async () => {
			signal.throwIfAborted();
			await originalRecords(installation).missing(row);
		},
		publish: async <T>(commit: () => Promise<T>) => {
			const result = await deliverCurrent(installation, row, async () => {
				const stat = await memberStat(row.path);
				if (
					!stat?.isFile() ||
					fileIdentity(stat) !== row.file_identity ||
					stat.size !== BigInt(row.size)
				)
					return null;
				return commit();
			});
			// Reconcile changed bytes outside the delivery lock, before Jobs reloads.
			if (result === null) await recheck();
			return result;
		},
	};
}

/** The Jobs endpoint never advertises an unchecked file as playable, even for an
 * individually verified layer in an incomplete composition. */
export async function downloadCapture(
	installation: RuntimeInstallation,
	reads: ReturnType<typeof createSlots>,
	id: string,
	ref: CaptureRef,
	request: AbortSignal,
	scope: { offlinePair?: PairRead } | SeedanceOriginals,
) {
	const pinned = captureRef(id, ref, "seedance" in scope);
	if (!pinned) return null;
	using reader = pairReader(installation, id, request, "seedance" in scope || !!scope.offlinePair);
	const { signal } = reader;
	let release = await reads.take(signal);
	try {
		const source = await capturedSource(installation, id, pinned, signal, scope);
		signal.throwIfAborted();
		if (!source) {
			release();
			return null;
		}
		release = reader.handoff(release);
		const body = attachment(source, signal, release);
		return new Response(body, {
			headers: {
				...mediaHeaders("image"),
				"Content-Type": "application/octet-stream",
				"Content-Disposition": `attachment; filename="${source.name}"`,
				"X-Siluet-Length": String(source.size),
			},
		});
	} catch (error) {
		release();
		throw error;
	}
}

function attachment(
	source: NonNullable<Awaited<ReturnType<typeof capturedSource>>>,
	signal: AbortSignal,
	release: () => void,
) {
	const failure = new Error("Saved file unavailable.");
	let timer: ReturnType<typeof setTimeout>;
	let stop: () => void;
	let last: Uint8Array | undefined;
	const stream = new TransformStream<Uint8Array, Uint8Array>({
		start(controller) {
			stop = () => controller.error(failure);
			signal.addEventListener("abort", stop, { once: true });
			timer = setTimeout(stop, imageIdleMs);
		},
		async transform(chunk, controller) {
			clearTimeout(timer);
			// Transform runs on demand, so a paused reader never holds the database lock.
			const current = await source.publish(async () => {
				signal.throwIfAborted();
				controller.enqueue(chunk);
				return true;
			}, chunk === last);
			if (!current) throw failure;
			timer = setTimeout(stop, imageIdleMs);
		},
	});
	const writer = stream.writable.getWriter();
	// Verify the entire file before streaming. Bind the second pass to the same
	// identity and withhold the last chunk until the streamed digest matches too.
	async function send() {
		try {
			const intact = await checkMember(source.path, source, source.size, false, signal);
			if (!intact || !(await intact.unchanged())) {
				await source.unavailable();
				throw failure;
			}
			if (fileIdentity(intact.identity) !== source.file_identity) {
				if ("pair" in source) await source.recheck();
				throw failure;
			}
			if ("pair" in source && !(await source.publish(async () => true, true))) throw failure;
			let remaining = source.size;

			const checked = await checkMember(source.path, source, source.size, false, signal, {
				matches: (stat) => fileIdentity(stat) === source.file_identity,
				async write(chunk) {
					remaining -= chunk.length;
					if (remaining === 0) last = Uint8Array.from(chunk);
					else await writer.write(Uint8Array.from(chunk));
				},
			});
			if (!checked || !last || !(await checked.unchanged())) {
				await source.unavailable();
				throw failure;
			}
			await writer.write(last);
			await writer.close();
		} catch (error) {
			// A change before the last chunk can fail checkMember before transform runs.
			if (error !== failure && !signal.aborted) await source.recheck().catch(() => {});
			stop();
		} finally {
			clearTimeout(timer);
			signal.removeEventListener("abort", stop);
			release();
		}
	}
	void send();
	return stream.readable;
}
