import { sql } from "drizzle-orm";
import type { GalleryItem, RecentFile } from "../core/contract";
import { type MediaItem, mediaUrl, shownAs, shownTypes } from "../core/media";
import { DamagedFile } from "./crypto/stream";
import type { Diagnostics } from "./diagnostics";
import { type Disk, DiskFull } from "./files/disk";
import { openFolder } from "./files/encrypted-folder";
import { detectType, extensionOf } from "./files/file-type";
import type { Requests } from "./jobs/requests";
import { changeJob, type Job, list as listOf, readJob } from "./jobs/table";
import { createListing } from "./library";
import { localDay } from "./local-day";
import type { MediaSource, SavedFile } from "./media/media";
import { createThumbnail } from "./media/thumbnail";
import { openDownload } from "./net/download";
import type { Network } from "./net/network";
import { oneAtATime } from "./one-at-a-time";
import { Refused } from "./refused";
import type { Connection, Storage, Transaction } from "./storage/storage";

const maxResultBytes = 2 * 1024 * 1024 * 1024;
/** A preview is made of a file up to this size, which is held in memory meanwhile. */
const maxImageBytes = 100 * 1024 * 1024;
const previewSuffix = ".preview";

type Asset = {
	seq: number;
	id: string;
	job: string | null;
	title: string;
	name: string;
	type: string;
	size: number;
	preview: number | null;
	missing: number;
	savedAt: number | null;
};
const columns = sql.raw(
	"seq, id, job, title, name, type, size, preview, missing, saved_at AS savedAt",
);

/** A result file and the job it belongs to. */
type ResultLink = {
	job: Pick<Job, "id" | "provider" | "title" | "model" | "endedAt">;
	position: number;
	url: string;
};

const toItem = ({ id, name, type, preview }: Asset): MediaItem => ({
	id,
	name,
	type,
	...(preview ? { preview: mediaUrl(id + previewSuffix) } : {}),
});

/** A model ID can hold a slash and other characters that no file name should have. */
const safeName = (text: string) =>
	text
		.replace(/[^\p{L}\p{N}._-]+/gu, "-")
		.replace(/^[.-]+|[.-]+$/g, "")
		.slice(0, 80) || "model";

/** The files of each of these jobs, in the order they were delivered. */
export async function filesOf(db: Pick<Connection, "all">, jobs: string[]) {
	const files = new Map<string, MediaItem[]>();
	if (!jobs.length) return files;
	const rows =
		await db.all<Asset>(sql`SELECT ${columns} FROM asset WHERE missing=0 AND job IN (${listOf(jobs)})
		ORDER BY position`);
	for (const row of rows)
		if (row.job) files.set(row.job, [...(files.get(row.job) ?? []), toItem(row)]);
	return files;
}

/** Finished files and their previews, encrypted in the data directory. */
export async function createGallery({
	storage,
	disk,
	diagnostics,
	requests,
	network,
	now,
	signal: stopping,
}: {
	storage: Storage;
	disk: Disk;
	diagnostics: Diagnostics;
	requests: Pick<Requests, "lines" | "deletion" | "readKept">;
	network?: Network;
	now: () => number;
	/** Aborts when the studio ends. */
	signal: AbortSignal;
}) {
	const files = await openFolder(storage, disk, "gallery");
	const previews = await openFolder(storage, disk, "previews");
	/** For a preview and its size on record, which change together, and for removing both. */
	const previewTurn = oneAtATime();
	/** For a new file, its row and its result, which change together. */
	const saveTurn = oneAtATime();
	// Read and changed in the same database turn as the visible files. Every opening starts anew.
	let revision = crypto.randomUUID();

	/** The file is in place, so show it, and mark the result it came from as saved. */
	async function show(id: string) {
		const others = await storage.transaction(async (tx) => {
			const asset = await tx.get<{ job: string | null; position: number }>(
				sql`UPDATE asset SET missing=0, saved_at=${now()} WHERE id=${id} RETURNING job, position`,
			);
			if (asset) revision = crypto.randomUUID();
			if (!asset?.job) return [];
			const { job, position } = asset;
			await tx.run(sql`UPDATE result SET state='saved' WHERE job=${job} AND position=${position}`);
			// A job that gave the file up looks again at what is left.
			if ((await readJob(tx, job))?.paused)
				await changeJob(tx, job, ["not-saved"], { paused: 0, actAt: now() });
			// Any other that was not finished is not needed any more.
			return tx.all<{ id: string; job: string }>(sql`DELETE FROM asset
				WHERE job=${job} AND position=${position} AND saved_at IS NULL RETURNING id, job`);
		});
		for (const { id, job } of others)
			if (await files.has(id))
				diagnostics.record({
					level: "warning",
					type: "gallery.unreadable",
					message: `Siluet could not read a file and saved it again. The old one is still in the gallery folder, as ${id}.`,
					job,
				});
	}

	/** Finish a save that stopped once its file was on record. False if there is no whole file. */
	const complete = (id: string) => saveTurn(() => completeInTurn(id));
	async function completeInTurn(id: string) {
		const asset = await storage.use((db) =>
			db.get<Asset>(sql`SELECT ${columns} FROM asset WHERE id=${id}`),
		);
		if (!asset || asset.savedAt !== null) return !!asset;
		const { job, size } = asset;
		const file = await files.openWhole(id, size, stopping).catch(async (error) => {
			if (!(error instanceof DamagedFile)) throw error;
			diagnostics.record({
				level: "warning",
				type: "gallery.damaged",
				message: "A save that stopped had left a damaged file, which Siluet deleted.",
				job: job ?? undefined,
			});
			await files.remove(id);
			return null;
		});
		await file?.close();
		if (file) await show(id);
		else await storage.use((db) => db.run(sql`DELETE FROM asset WHERE id=${id}`));
		return !!file;
	}

	/** Delete partial files, and note which files are gone. The owner waits for this. */
	async function reconcile() {
		const rows = await storage.use((db) =>
			db.all<Pick<Asset, "id" | "preview" | "missing" | "savedAt">>(
				sql`SELECT id, preview, missing, saved_at AS savedAt FROM asset`,
			),
		);
		const present = await files.clear();
		const withPreview = await previews.clear();
		for (const { id, preview } of rows)
			if (preview && !withPreview.has(id))
				await storage.use((db) => db.run(sql`UPDATE asset SET preview=NULL WHERE id=${id}`));
		const changed = rows.filter(
			({ id, missing, savedAt }) => savedAt !== null && present.has(id) === !!missing,
		);
		for (const { id, missing } of changed)
			await storage.use((db) =>
				db.run(sql`UPDATE asset SET missing=${missing ? 0 : 1} WHERE id=${id}`),
			);
		const lost = changed.filter(({ missing }) => !missing).length;
		if (lost)
			diagnostics.record({
				level: "warning",
				type: "gallery.missing",
				message: `${lost} saved ${lost === 1 ? "file is" : "files are"} no longer in the gallery folder.`,
			});
	}
	await reconcile();

	const read = (id: string) =>
		storage.use((db) =>
			db.get<Asset>(sql`SELECT ${columns} FROM asset WHERE id=${id} AND missing=0`),
		);

	/** With the first lines of their jobs' prompts. */
	async function describe(
		assets: Asset[],
		matched?: Map<string, string>,
	): Promise<Omit<GalleryItem, "kind">[]> {
		const lines = matched ?? (await requests.lines(assets.flatMap(({ job }) => job ?? [])));
		return assets.map((asset) => {
			const promptLine = asset.job && lines.get(asset.job);
			return {
				...toItem(asset),
				...(asset.job ? { job: asset.job } : {}),
				...(promptLine ? { promptLine } : {}),
				title: asset.title,
				savedAt: asset.savedAt ?? 0,
				size: asset.size,
			};
		});
	}

	/** Keep a small picture of a file, unless it has one or was removed. False if this is no image. */
	async function storePreview(id: string, readImage: () => Promise<Buffer>) {
		let isRead = false;
		const image = await createThumbnail(async () => {
			stopping.throwIfAborted();
			const bytes = await readImage();
			isRead = true;
			return bytes;
		}).catch((error) => {
			// Only an image that is broken or too large never gets one. The next opening tries any other.
			if (isRead || error instanceof RangeError) return null;
			throw error;
		});
		const record = (size: number) =>
			storage.use((db) => db.run(sql`UPDATE asset SET preview=${size} WHERE id=${id}`));
		await previewTurn(async () => {
			const asset = await read(id);
			if (!asset || asset.preview) return;
			if (!image) return record(0);
			const size = image.length;
			const options = { limit: maxImageBytes, size, signal: stopping };
			await using file = await previews.write(id, image, options);
			await record(size);
			await file.place();
		});
		return !!image;
	}
	/** Delete a damaged preview, so that it is made again. It may have been by now. */
	const dropPreview = (id: string) =>
		previewTurn(async () => {
			const asset = await read(id);
			if (!asset?.preview) return;
			const file = await previews.openWhole(id, asset.preview, stopping).catch((error) => {
				if (error instanceof DamagedFile) return null;
				throw error;
			});
			if (file) return file.close();
			await previews.remove(id);
			await storage.use((db) => db.run(sql`UPDATE asset SET preview=NULL WHERE id=${id}`));
		});
	const previewOf = ({ id, size }: Pick<Asset, "id" | "size">) =>
		storePreview(id, async () => {
			const file = await files.open(id, size);
			if (!file) throw new Error("The file is gone.");
			return file.bytes(maxImageBytes).finally(file.close);
		}).catch(() => {});

	const source: MediaSource = {
		find: (ids) =>
			storage.use((db) =>
				db.all<SavedFile>(sql`SELECT id, name, size, saved_at AS savedAt FROM asset
					WHERE missing=0 AND id IN (${listOf(ids)})`),
			),
		async open(id, isExpected = false) {
			const isPreview = id.endsWith(previewSuffix);
			const asset = await read(isPreview ? id.slice(0, -previewSuffix.length) : id);
			const warn = (type: string, message: string) =>
				diagnostics.record({ level: "warning", type, message, job: asset?.job ?? undefined });
			if (!asset && isExpected) warn("gallery.removed", "A file was removed during a download.");
			if (!asset || (isPreview && !asset.preview)) return null;
			const { name, type, size } = isPreview
				? { name: "preview.webp", type: "image/webp", size: asset.preview ?? 0 }
				: asset;
			const kind = isPreview ? "preview" : "file";
			const note = async (error: unknown): Promise<never> => {
				if (!(error instanceof DamagedFile)) {
					// Only the system gives its errors a code. A lock closes files too, which is no fault.
					if (!stopping.aborted && typeof (error as NodeJS.ErrnoException)?.code === "string")
						warn("gallery.unreadable", `Siluet could not read a ${kind} in Gallery.`);
					throw error;
				}
				warn("gallery.damaged", `A ${kind} in Gallery is damaged and does not open.`);
				if (isPreview) await dropPreview(asset.id).catch(() => {});
				throw error;
			};
			const file = await (isPreview ? previews : files).open(asset.id, size).catch(note);
			if (!file) {
				if (!isPreview) warn("gallery.missing", "A saved file is no longer in the gallery folder.");
				return null;
			}
			const { read: readAt, close } = file;
			return { name, type, size, handle: { read: (...at) => readAt(...at).catch(note), close } };
		},
	};

	return {
		...source,
		revision: () => revision,
		/** A removed job leaves its files in Gallery. */
		async detach(tx: Transaction, job: string) {
			const { changes } = await tx.run(sql`UPDATE asset SET job=NULL WHERE job=${job}`);
			if (changes) revision = crypto.randomUUID();
		},
		list: createListing<GalleryItem>({
			view: "gallery",
			storage,
			requests,
			signal: stopping,
			async describe(where, lines) {
				const rows = await storage.use((db) =>
					db.all<Asset>(sql`SELECT ${columns} FROM asset WHERE missing=0 AND ${where}`),
				);
				return (await describe(rows, lines)).map((file) => ({
					...file,
					kind: shownAs(file.type) ?? "other",
				}));
			},
		}),
		/** The newest pictures and videos. */
		async recent(limit: number): Promise<RecentFile[]> {
			const rows = await storage.use((db) =>
				db.all<Asset>(sql`SELECT ${columns} FROM asset WHERE missing=0
					AND type IN (${listOf(shownTypes)}) ORDER BY saved_at DESC, seq DESC LIMIT ${limit}`),
			);
			return (await describe(rows)).map(({ size: _, ...file }) => file);
		},
		/** Delete a file for good. */
		remove: (id: string) =>
			previewTurn(async () => {
				if (!(await read(id))) return;
				// In this order, a stop in between leaves no file without a row.
				await previews.remove(id);
				await files.remove(id);
				await storage.use(async (db) => {
					await db.run(sql`DELETE FROM asset WHERE id=${id}`);
					revision = crypto.randomUUID();
				});
			}),
		/** Keep a still that the browser took from a video. */
		async setPoster(id: string, image: Buffer) {
			const asset = await read(id);
			if (!asset || shownAs(asset.type) !== "video")
				throw new Refused(404, "This video is not in Gallery.");
			if (asset.preview) return;
			const stored = await storePreview(id, async () => image).catch((error) => {
				if (stopping.aborted) throw new Refused(409, "Siluet is locking. Try again after that.");
				if (error instanceof DiskFull) throw new Refused(409, error.message);
				throw error;
			});
			if (!stored) throw new Refused(415, "The poster is not an image.");
		},
		/**
		 * Download one result and add it to Gallery. The file is complete and flushed before it is on
		 * record, and on record before it is in place, so the next opening can finish a save that stops.
		 * Null when `finish` was faster.
		 */
		async save({ job, position, url }: ResultLink, signal: AbortSignal) {
			const earlier = await storage.use((db) =>
				db.all<Asset>(sql`SELECT ${columns} FROM asset
					WHERE job=${job.id} AND position=${position} ORDER BY seq`),
			);
			// While one cannot be read, a new download can take its place.
			for (const { id, type, size } of earlier)
				if (await complete(id).catch(() => false)) {
					if (shownAs(type) === "image") await previewOf({ id, size });
					return { size };
				}
			signal.throwIfAborted();
			const isSaved = (db: Pick<Connection, "get">) =>
				db.get(sql`SELECT 1 FROM result
					WHERE job=${job.id} AND position=${position} AND state='saved'`);
			// The owner may even have deleted that file since.
			if (await storage.use(isSaved)) return null;
			const stop = new AbortController();
			try {
				const download = await openDownload(url, {
					signal: AbortSignal.any([signal, stop.signal]),
					network,
				});
				const id = crypto.randomUUID();
				await using file = await files.write(id, download.body, {
					limit: maxResultBytes,
					size: download.size,
					signal,
				});
				const { size, head } = file;
				const type = detectType(head);
				const name = `${localDay(job.endedAt ?? 0)} ${safeName(job.model)} ${job.id.replaceAll("-", "").slice(0, 12)} ${position + 1}.${extensionOf(type)}`;
				const isNew = await saveTurn(async () => {
					signal.throwIfAborted();
					if (await storage.use(isSaved)) return false;
					await storage.transaction(async (tx) => {
						// The owner may have removed the job meanwhile. The file is still theirs.
						const known = await tx.get(sql`SELECT 1 FROM job WHERE id=${job.id}`);
						await tx.run(sql`INSERT INTO asset (id, job, position, provider, model, title, name, type, kind, size, missing)
							VALUES (${id}, ${known ? job.id : null}, ${position}, ${job.provider}, ${job.model}, ${job.title},
								${name}, ${type}, ${shownAs(type) ?? "other"}, ${size}, 1)`);
					});
					await file.place();
					await show(id);
					return true;
				});
				if (!isNew) return null;
				if (shownAs(type) === "image") await previewOf({ id, size });
				return { size };
			} finally {
				stop.abort();
			}
		},
		/**
		 * Finish the saves and previews that a stopped process did not get to. Reading a large file to
		 * its end takes seconds, so this runs once the studio is open.
		 */
		async finish() {
			const unfinished = await storage.use((db) =>
				db.all<{ id: string }>(sql`SELECT id FROM asset WHERE saved_at IS NULL`),
			);
			// One that cannot be read now is tried again when its job saves, or at the next opening.
			for (const { id } of unfinished) if (!stopping.aborted) await complete(id).catch(() => {});
			// Leave room for the first page to open even if the whole collection needs previews.
			let before = Number.MAX_SAFE_INTEGER;
			while (!stopping.aborted) {
				const rows = await storage.use((db) =>
					db.all<Pick<Asset, "seq" | "id" | "size">>(
						sql`SELECT seq, id, size FROM asset WHERE preview IS NULL AND missing=0
							AND kind='image' AND seq<${before} ORDER BY seq DESC LIMIT 60`,
					),
				);
				if (!rows.length) break;
				for (const asset of rows) {
					if (stopping.aborted) return;
					before = asset.seq;
					await previewOf(asset);
				}
			}
		},
	};
}
export type Gallery = Awaited<ReturnType<typeof createGallery>>;
