import { once } from "node:events";
import type { SetPosition } from "../../../shared/gallery/image-set";
import { galleryImageLimits } from "../../../shared/gallery/limits";
import { originalSummaries } from "../../db/gallery-delivery";
import { pendingOriginalRemovals } from "../../db/gallery-original";
import { reopenedPairs } from "../../db/pair-recovery";
import { pairSettlement } from "../../db/pair-settlement";
import { type RuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";
import type { RecordEvent } from "../diagnostics/recorder";
import { reserveDisk } from "../media-staging/disk-space";
import { type CaptureRef, downloadCapture } from "./captured-original";
import type { OpenedImage } from "./image-response";
import { originalExports } from "./original-export";
import { originalStorage } from "./original-storage";
import type { PairRead, SeedanceOriginals } from "./pair-delivery";
import { pairDetail } from "./pair-detail";
import { openPairMedia, pairThumbnail } from "./pair-media";
import { pairPosters } from "./pair-poster";
import { jointRemoval, pendingPairRemoval } from "./pair-removal";
import { pairTiles } from "./pair-tiles";
import { posterRecordSize } from "./poster-storage";
import { createSlots } from "./slots";
import { galleryStorage } from "./storage";
import { encodePoster, encodeThumbnail } from "./thumbnail";

/** Image buffers the Gallery route holds at once, from read to the end of each response (D5). */
const imageReads = 2;

/** Direct offline fixture only. Attachments and verified JPEGs share both read permits. */
export function seedanceDelivery(
	installation: RuntimeInstallation,
	seedance: PairRead & { verification?: ReturnType<typeof createSlots> },
	lost?: SeedanceOriginals["lost"],
) {
	const scope = { seedance, lost };
	const reads = createSlots(imageReads);
	const exports = originalExports(installation, scope);
	return {
		pairThumbnail: seedance.verification
			? pairThumbnail(
					installation,
					scope,
					reads,
					createSlots(1),
					seedance.verification,
					() => undefined,
				)
			: undefined,
		pairTiles: (signal: AbortSignal) => pairTiles(installation, scope, signal),
		pairDetail: (id: string, signal: AbortSignal) => pairDetail(installation, scope, id, signal),
		openPairMedia: (
			id: string,
			position: number,
			revision: string,
			head: boolean,
			request: AbortSignal,
		) =>
			openPairMedia(
				installation,
				reads,
				scope,
				id,
				position,
				revision,
				head,
				request,
				() => undefined,
			),
		downloadCapture: (id: string, ref: CaptureRef, signal: AbortSignal) =>
			downloadCapture(installation, reads, id, ref, signal, scope),
		exportPairMedia: (id: string, request: AbortSignal, ref: CaptureRef) =>
			exports.exportFile(id, request, "verified", ref),
		exportOriginal: (id: string, request: AbortSignal, ref: CaptureRef) =>
			exports.exportFile(id, request, "original", ref),
	};
}

/** The owner's view of the local Gallery. Automatic Save (auto-save.ts) publishes into it. */
export function createGallery(
	installation: RuntimeInstallation,
	{
		record,
		verification = createSlots(1),
		onRemovalCommitted,
		offlinePair,
	}: {
		record?: RecordEvent;
		offlinePair?: PairRead;
		verification?: ReturnType<typeof createSlots>;
		onRemovalCommitted?: (id: string) => Promise<void>;
	} = {},
) {
	const storage = galleryStorage(installation, record);
	const originals = originalStorage(installation);
	const exports = originalExports(installation, { storage, offlinePair });
	const reads = createSlots(imageReads);
	const posters = offlinePair && pairPosters(installation, offlinePair, verification);
	const thumbnails = createSlots(1);
	let largeCover: { request: AbortSignal; drain: EventTarget } | undefined;

	// Leaving the grid cancels its request, but sharp can still hold the 8K buffer.
	function beforeBuffer(signal: AbortSignal) {
		return largeCover?.request.aborted ? once(largeCover.drain, "done", { signal }) : undefined;
	}

	async function thumbnailBytes(id: string, signal: AbortSignal) {
		try {
			return await reads.run(signal, async () => {
				const image = await storage.read(id, signal);
				if (!image) return null;
				if (image.bytes.length > galleryImageLimits.bytes)
					largeCover = { request: signal, drain: new EventTarget() };
				return verification.run(signal, () => encodeThumbnail(image.bytes));
			});
		} finally {
			// A finished 8K cover can otherwise stay resident through the next Gallery read.
			if (largeCover) {
				Bun.gc(true);
				largeCover.drain.dispatchEvent(new Event("done"));
				largeCover = undefined;
			}
		}
	}

	return {
		removePair:
			offlinePair && onRemovalCommitted
				? jointRemoval(installation, offlinePair, onRemovalCommitted, "jobs")
				: undefined,
		removeGalleryPair:
			offlinePair && onRemovalCommitted
				? jointRemoval(installation, offlinePair, onRemovalCommitted, "gallery")
				: undefined,
		pendingPairRemoval: offlinePair ? pendingPairRemoval(installation, offlinePair) : undefined,
		pairTiles: offlinePair
			? (signal: AbortSignal) => pairTiles(installation, { offlinePair }, signal)
			: undefined,
		pairDetail: offlinePair
			? (id: string, signal: AbortSignal, withPoster = false) =>
					pairDetail(installation, { offlinePair, withPoster }, id, signal)
			: undefined,
		pairPosterEnabled: () => !!offlinePair?.enabled(),
		pairPoster: posters?.read,
		savePairPoster: posters?.save,
		pairThumbnail: offlinePair
			? pairThumbnail(installation, { offlinePair }, reads, thumbnails, verification, beforeBuffer)
			: undefined,
		openPairMedia: offlinePair
			? (id: string, position: number, revision: string, head: boolean, signal: AbortSignal) =>
					openPairMedia(
						installation,
						reads,
						{ offlinePair },
						id,
						position,
						revision,
						head,
						signal,
						beforeBuffer,
					)
			: undefined,
		/** Sweep interrupted saves before selecting pairs for one recovery read per job. */
		async recover(pair?: Pick<PairRead, "enabled" | "now">) {
			// Delivery access alone cannot authorize paired cleanup. Once withdrawn,
			// no later step can resume this startup with a skipped prerequisite.
			const runtime = runtimeEntry(installation);
			let live = pair?.enabled() === true;
			const enabled = () => {
				live = live && !runtime.closing.signal.aborted && pair?.enabled() === true;
				return live;
			};
			await storage.recover();
			await originals.recover(pair && enabled);
			let interrupted = 0;
			if (pair && enabled() && !runtime.unsweptAttempts?.size) {
				interrupted = await pairSettlement(installation, enabled).recoverCrashedPairs(pair.now());
				if (enabled()) await originals.pendingPairs(enabled);
			}
			await exports.recover();
			if (!pair) return;
			if (!enabled() || runtime.unsweptAttempts?.size) return { interrupted };
			const pairs = await reopenedPairs(installation);
			return { interrupted, pairs: enabled() ? pairs : undefined };
		},
		originals: (ids: readonly string[]) => originalSummaries(installation, ids),
		pendingRemovals: (ids: readonly string[]) =>
			installation.use((db) => pendingOriginalRemovals(db, ids)),
		removeOriginals: (id: string, confirmation: "remove" | "retry") =>
			storage.remove(id, onRemovalCommitted, confirmation),
		exportOriginal: (id: string, request: AbortSignal, position?: SetPosition | CaptureRef) =>
			exports.exportFile(id, request, "original", position),
		exportPairMedia: offlinePair
			? (id: string, request: AbortSignal, ref: CaptureRef) =>
					exports.exportFile(id, request, "verified", ref)
			: undefined,
		downloadCapture: (id: string, ref: CaptureRef, signal: AbortSignal) =>
			downloadCapture(installation, reads, id, ref, signal, { offlinePair }),
		openVideo: storage.openVideo,
		poster: storage.poster,
		async savePoster(
			id: string,
			revision: string,
			mime: string,
			bytes: Buffer,
			signal: AbortSignal,
		) {
			if (!(await storage.needsPoster(id, revision))) return false;
			const poster = await verification.run(signal, () =>
				encodePoster(bytes, mime).catch(() => null),
			);
			signal.throwIfAborted();
			if (!poster) return null;
			using _disk = reserveDisk(installation, installation.directory, posterRecordSize(poster));
			return await storage.savePoster(id, revision, poster, signal);
		},
		get: storage.get,
		series: storage.series,
		list: storage.list,
		// Queue before taking a reader so thumbnails cannot tie up both original reads.
		// Wait for the shared decoder only after the checked cover is available.
		thumbnail(id: string, signal: AbortSignal, retained?: string | null) {
			return thumbnails.run(signal, async () => {
				let current = await storage.imageRevision(id);
				// Retry missing positions can publish a different cover while reading or encoding.
				for (let attempt = 0; current && attempt < 2; attempt++) {
					const { revision, multiple } = current;
					const reuse = revision === retained;
					if (reuse && !multiple) return { revision, bytes: null };
					const result = reuse
						? await storage.headImage(id, (work) => reads.run(signal, work), signal)
						: await thumbnailBytes(id, signal);
					current = await storage.imageRevision(id);
					if (current?.revision !== revision) continue;
					if (!result) throw new Error("Cannot read the saved cover.");
					return { revision, bytes: Buffer.isBuffer(result) ? result : null };
				}
				if (current) throw new Error("The saved cover changed twice.");
				return null;
			});
		},
		headImage(id: string, signal = new AbortController().signal, position?: SetPosition) {
			return storage.headImage(id, (work) => reads.run(signal, work), signal, position);
		},
		/**
		 * Read a saved image under one of the route's permits, waiting for one unless `signal`
		 * aborts; a request that aborts before or during the read releases its permit. The caller
		 * releases it once the response is done with the bytes.
		 */
		async openImage(
			id: string,
			signal: AbortSignal,
			position?: SetPosition,
		): Promise<OpenedImage | null> {
			const release = await reads.take(signal);
			try {
				signal.throwIfAborted();
				const image = await storage.read(id, signal, position, () => beforeBuffer(signal));
				signal.throwIfAborted();
				if (image) return { ...image, size: image.bytes.length, release };
			} catch (error) {
				release();
				// An aborted read rejects with the request's own reason.
				signal.throwIfAborted();
				throw error;
			}
			release();
			return null;
		},
		remove: (id: string) => storage.remove(id, onRemovalCommitted),
	};
}
