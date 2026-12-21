import type { SetMime, SetPosition } from "../../../../shared/gallery/image-set";
import * as items from "../../../db/gallery-items";
import { ordinaryOwner } from "../../../db/gallery-ownership";
import { type PositionedHeader, positionedHeader } from "../../../db/gallery-positioned";
import type { gallerySetStore } from "../../../db/gallery-set";
import type { Installation } from "../../../db/installation";
import { type BeforeImageBuffer, type FileIdentity, fileIdentity } from "../file-integrity";
import {
	positionedManifest,
	positionedPresent,
	readPositionedMember,
	readPositionedText,
} from "../positioned-storage";
import { posterRevision } from "../poster-storage";
import type { VideoGuard } from "../video-response";
import { isSeries } from "./entries";
import { checkedImage, checkedVideo, hash, originalPath, savedImageStat } from "./files";
import type { verifiedSetReader } from "./sets";

export function galleryReads(
	installation: Installation,
	sets: ReturnType<typeof gallerySetStore>,
	verified: ReturnType<typeof verifiedSetReader>,
) {
	const { checkedSet } = verified;
	const { directory, use } = installation;
	const liveUpdate = items.liveUpdate(installation);
	const current = (row: items.PositionedRow) => use((db) => items.currentPublication(db, row));

	// Serialize the ownership check and enqueue, never the file read or a paused stream.
	function guard(id: string, signal: AbortSignal): VideoGuard {
		return {
			signal,
			enabled: () => !signal.aborted,
			release: (_last, enqueue) =>
				use(async (db) => {
					if (!(await ordinaryOwner(db, id))) throw Error("Saved file unavailable.");
					enqueue();
				}),
		};
	}

	// Only the row lookup holds the installation connection; the file is opened, read and
	// hashed outside it, as a video is.
	async function imageRow(id: string) {
		const row = await use((db) => items.galleryMedia(db, id));
		return row?.state === "saved" && row.mime !== "video/mp4" ? row : null;
	}
	async function checkedPositioned(
		row: items.GalleryRow,
		header: PositionedHeader,
		position: number,
		mode: "read" | "head" | "export",
		signal?: AbortSignal,
		beforeBuffer?: BeforeImageBuffer,
	) {
		const id = row.job_id;
		if (!Number.isInteger(position) || position < 1 || position > header.delivered) return null;
		const manifest = await use((db) => positionedManifest(db, id, header));
		const found =
			manifest &&
			(await positionedPresent(directory, id, manifest)) &&
			(await readPositionedText(directory, id, header)) &&
			(await readPositionedMember(directory, id, manifest, position, mode, signal, beforeBuffer));
		signal?.throwIfAborted();
		if (!found) {
			await items.markPositionedUnavailable(liveUpdate, id, header);
			return null;
		}
		return (await use((db) => items.currentPositioned(db, id, header))) ? found : null;
	}

	return {
		/** Pin one original and publish its copy only while the same revision is current. */
		async exportSource(id: string, signal: AbortSignal, position?: SetPosition) {
			const row = await use((db) => items.galleryWithJob(db, id));
			if (row?.state !== "saved") return null;
			if (position === undefined && (row.set_attempt || row.positioned_attempt)) return null;
			const header = row.positioned_attempt
				? await use((db) => positionedHeader(db, id))
				: undefined;
			if (row.positioned_attempt && header?.attempt !== row.positioned_attempt) return null;
			const source = row.set_attempt
				? await checkedSet(row, position, "export", signal)
				: header && position !== undefined
					? await checkedPositioned(row, header, position, "export", signal)
					: position === undefined
						? {
								path: originalPath(directory, id),
								mime: row.mime,
								size: row.size,
								digest: row.digest,
							}
						: null;
			if (!source) return null;
			return {
				...source,
				positioned: Boolean(header),
				series: isSeries(row),
				async unavailable() {
					if (row.set_attempt) await sets.unavailable(id, row.set_attempt);
					else if (header) await items.markPositionedUnavailable(liveUpdate, id, header);
					else await items.markUnavailable(liveUpdate, row);
				},
				publish: (identity: FileIdentity, commit: () => Promise<string>) =>
					use(async (db) => {
						const current = await items.currentPublication(db, row);
						if (!current) return null;
						const path = await commit();
						if (row.set_attempt && position !== undefined) {
							// A cold export verifies the selected member while copying. Merge
							// with sibling reads only after confirming the same saved revision.
							verified.exported(id, row.set_attempt, position, identity);
						}
						return path;
					}),
			};
		},
		async imageRevision(id: string) {
			const row = await imageRow(id);
			if (!row) return null;
			const attempt = row.set_attempt ?? row.positioned_attempt;
			if (attempt) return { revision: hash(JSON.stringify([id, attempt])), multiple: true };
			const stat = await savedImageStat(directory, liveUpdate, row);
			if (!stat || !(await current(row))) return null;
			return {
				revision: hash(JSON.stringify([id, row.saved_at, row.digest, fileIdentity(stat)])),
				multiple: false,
			};
		},
		async openVideo(
			id: string,
			metadataOnly = false,
			revision: string | null = null,
			signal?: AbortSignal,
		) {
			const row = await use((db) => items.galleryMedia(db, id));
			if (
				row?.state !== "saved" ||
				row.mime !== "video/mp4" ||
				(revision !== null && revision !== posterRevision(row))
			)
				return null;
			const video = await checkedVideo(directory, liveUpdate, row, metadataOnly, signal);
			if (!video) return null;
			let keep = false;
			try {
				keep = Boolean(await current(row));
				return keep ? { ...video, ...(signal && { guard: guard(id, signal) }) } : null;
			} finally {
				if (!keep) await video.handle.close();
			}
		},
		/**
		 * A saved image's bytes after its digest check, or null once it is unavailable. An abort of
		 * `signal` stops the file read and rejects; the image stays available.
		 */
		async read(
			id: string,
			signal?: AbortSignal,
			position?: SetPosition,
			beforeBuffer?: BeforeImageBuffer,
		) {
			const row = await imageRow(id);
			if (row?.set_attempt) {
				const result = await checkedSet(row, position, "read", signal, beforeBuffer);
				return result?.bytes
					? { mime: result.mime, bytes: result.bytes, ...(signal && { guard: guard(id, signal) }) }
					: null;
			}
			const positioned = row?.positioned_attempt && (await use((db) => positionedHeader(db, id)));
			if (row && positioned) {
				const result = await checkedPositioned(
					row,
					positioned,
					position ?? 1,
					"read",
					signal,
					beforeBuffer,
				);
				return result?.bytes
					? {
							mime: result.mime,
							bytes: result.bytes,
							positioned: true as const,
							...(signal && { guard: guard(id, signal) }),
						}
					: null;
			}
			if (position !== undefined) return null;
			const bytes = row && (await checkedImage(directory, liveUpdate, row, signal, beforeBuffer));
			return row && bytes && (await current(row))
				? { mime: row.mime as SetMime, bytes, ...(signal && { guard: guard(id, signal) }) }
				: null;
		},
		/** A saved image's type and size. For an image set, check the member without retaining bytes. */
		async headImage(
			id: string,
			withReadSlot: (work: () => ReturnType<typeof checkedSet>) => ReturnType<typeof checkedSet>,
			signal?: AbortSignal,
			position?: SetPosition,
		) {
			const row = await imageRow(id);
			if (!row) return null;
			if (row.set_attempt) {
				const result = await withReadSlot(() => checkedSet(row, position, "head", signal));
				return result && { mime: result.mime, size: result.size };
			}
			const positioned = row.positioned_attempt && (await use((db) => positionedHeader(db, id)));
			if (positioned) {
				const result = await withReadSlot(() =>
					checkedPositioned(row, positioned, position ?? 1, "head", signal),
				);
				return result && { mime: result.mime, size: result.size, positioned: true as const };
			}
			if (position !== undefined) return null;
			if ((await savedImageStat(directory, liveUpdate, row)) && (await current(row)))
				return { mime: row.mime as SetMime, size: row.size };
			return null;
		},
	};
}
