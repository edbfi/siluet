import { constants } from "node:fs";
import {
	access,
	mkdir,
	open,
	readdir,
	rename,
	rm,
	stat,
	writeFile as write,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { sql } from "drizzle-orm";
import type { GalleryItem, GalleryPage, RecentFile } from "../core/contract";
import { type MediaItem, mediaUrl, shownAs, shownTypes } from "../core/media";
import type { Diagnostics } from "./diagnostics";
import type { Disk } from "./files/disk";
import { detectType, extensionOf } from "./files/file-type";
import { hashFile, headBytes, writeFile } from "./files/write-file";
import type { Requests } from "./jobs/requests";
import { type Job, list as listOf } from "./jobs/table";
import type { MediaSource } from "./media/media";
import { createThumbnail } from "./media/thumbnail";
import { openDownload } from "./net/download";
import type { Network } from "./net/network";
import { Refused } from "./refused";
import { syncDirectory } from "./storage/directory-sync";
import type { Connection, Storage } from "./storage/storage";

const maxResultBytes = 2 * 1024 * 1024 * 1024;
const pageSize = 60;
const previewSuffix = ".preview";

type Asset = {
	seq: number;
	id: string;
	job: string | null;
	title: string;
	file: string;
	type: string;
	size: number;
	preview: number | null;
	savedAt: number;
};
const columns = sql.raw("seq, id, job, title, file, type, size, preview, saved_at AS savedAt");

/** A result file and the job it belongs to. */
type ResultLink = {
	job: Pick<Job, "id" | "title" | "model" | "endedAt">;
	position: number;
	url: string;
	/** Saved files of the job that this link may lead to as well. */
	known: readonly SavedFile[];
};
/** A file of a job, by the position of its result. */
export type SavedFile = { position: number; file: string; size: number };

const toItem = ({ id, file, type, preview }: Asset): MediaItem => ({
	id,
	name: file,
	type,
	...(preview ? { preview: mediaUrl(id + previewSuffix) } : {}),
});

/** A model ID can hold a slash and other characters that no file name should have. */
const safeName = (text: string) =>
	text
		.replace(/[^\p{L}\p{N}._-]+/gu, "-")
		.replace(/^[.-]+|[.-]+$/g, "")
		.slice(0, 80) || "model";

function dateOf(time: number) {
	const date = new Date(time);
	const two = (value: number) => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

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

/** Finished files, kept in the data directory's `gallery` folder under names a person can read. */
export async function createGallery({
	storage,
	disk,
	diagnostics,
	requests,
	network,
	now,
}: {
	storage: Storage;
	disk: Disk;
	diagnostics: Diagnostics;
	requests: Pick<Requests, "lines" | "deletion">;
	network?: Network;
	now: () => number;
}) {
	const folder = join(storage.directory, "gallery");
	const previews = join(storage.directory, "previews");
	for (const path of [folder, previews]) await mkdir(path, { recursive: true, mode: 0o700 });
	const previewOf = (id: string) => join(previews, `${id}.webp`);
	const isPartial = (name: string) => name.startsWith(".") && name.endsWith(".partial");

	/** Add a file that is in place, and mark the result it came from as saved. */
	async function add(
		job: Pick<Job, "id" | "title">,
		position: number,
		{ file, type, size }: Pick<Asset, "file" | "type" | "size">,
	) {
		const id = crypto.randomUUID();
		await storage.transaction(async (tx) => {
			// The owner may have removed the job meanwhile. The file is still theirs.
			const known = await tx.get(sql`SELECT 1 FROM job WHERE id=${job.id}`);
			await tx.run(sql`INSERT INTO asset (id, job, position, title, file, type, size, saved_at)
				VALUES (${id}, ${known ? job.id : null}, ${position}, ${job.title}, ${file}, ${type}, ${size}, ${now()})`);
			await tx.run(
				sql`UPDATE result SET state='saved' WHERE job=${job.id} AND position=${position}`,
			);
		});
		return id;
	}

	/** Add the files that were put in place just before Siluet stopped. */
	async function completeSaves(present: Set<string>) {
		const rows = await storage.use((db) =>
			db.all<{ id: string; title: string; position: number; file: string }>(
				sql`SELECT job.id, job.title, result.position, result.file FROM result
					JOIN job ON job.id=result.job WHERE result.state<>'saved' AND result.file IS NOT NULL`,
			),
		);
		for (const { position, file, ...job } of rows.filter(({ file }) => present.has(file))) {
			const content = Bun.file(join(folder, file));
			const type = detectType(Buffer.from(await content.slice(0, headBytes).arrayBuffer()));
			await add(job, position, { file, type, size: content.size });
		}
	}

	/** Delete what was never finished, and note which files are gone. No finished file is deleted. */
	async function reconcile() {
		const names = await readdir(folder);
		for (const name of names.filter(isPartial)) await rm(join(folder, name), { force: true });
		for (const name of await readdir(previews))
			if (name.endsWith(".partial")) await rm(join(previews, name), { force: true });
		const present = new Set(names);
		await completeSaves(present);
		const rows = await storage.use((db) =>
			db.all<{ id: string; file: string; missing: number }>(
				sql`SELECT id, file, missing FROM asset`,
			),
		);
		const changed = rows.filter(({ file, missing }) => present.has(file) === !!missing);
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
	async function describe(assets: Asset[]): Promise<Omit<GalleryItem, "kind">[]> {
		const lines = await requests.lines(assets.flatMap(({ job }) => job ?? []));
		return assets.map((asset) => {
			const promptLine = asset.job && lines.get(asset.job);
			return {
				...toItem(asset),
				...(asset.job ? { job: asset.job } : {}),
				...(promptLine ? { promptLine } : {}),
				title: asset.title,
				savedAt: asset.savedAt,
				size: asset.size,
			};
		});
	}

	async function storePreview(id: string, source: Buffer | string) {
		const image = await createThumbnail(source).catch(() => null);
		if (image) {
			const partial = `${previewOf(id)}.partial`;
			await write(partial, image, { mode: 0o600 });
			await rename(partial, previewOf(id));
		}
		await storage.use((db) =>
			db.run(sql`UPDATE asset SET preview=${image ? 1 : 0} WHERE id=${id}`),
		);
		return !!image;
	}

	const source: MediaSource = {
		async open(id) {
			const preview = id.endsWith(previewSuffix);
			const asset = await read(preview ? id.slice(0, -previewSuffix.length) : id);
			if (!asset || (preview && !asset.preview)) return null;
			const path = preview ? previewOf(asset.id) : join(folder, asset.file);
			const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
			const { size } = await handle.stat();
			return preview
				? { name: "preview.webp", type: "image/webp", size, handle }
				: { name: asset.file, type: asset.type, size, handle };
		},
	};

	return {
		...source,
		/** Newest first. */
		async list(cursor?: string): Promise<GalleryPage> {
			const deletion = requests.deletion();
			const before = cursor && /^\d{1,15}$/.test(cursor) ? Number(cursor) : null;
			const rows = await storage.use((db) =>
				db.all<Asset>(sql`SELECT ${columns} FROM asset WHERE missing=0
					AND (${before} IS NULL OR seq<${before}) ORDER BY seq DESC LIMIT ${pageSize + 1}`),
			);
			const files = await describe(rows.slice(0, pageSize));
			const items = files.map((file) => ({
				...file,
				kind: shownAs(file.type) ?? ("other" as const),
			}));
			const last = rows[pageSize - 1];
			const page = { items, deletion };
			return rows.length > pageSize && last ? { ...page, next: String(last.seq) } : page;
		},
		/** The newest pictures and videos. */
		async recent(limit: number): Promise<RecentFile[]> {
			const rows = await storage.use((db) =>
				db.all<Asset>(sql`SELECT ${columns} FROM asset WHERE missing=0
					AND type IN (${listOf(shownTypes)}) ORDER BY seq DESC LIMIT ${limit}`),
			);
			return (await describe(rows)).map(({ size: _, ...file }) => file);
		},
		/** Delete a file for good. */
		async remove(id: string) {
			const asset = await read(id);
			if (!asset) return;
			// The row goes last. After a crash in between, the next start finds the file missing.
			await rm(join(folder, asset.file), { force: true });
			await rm(previewOf(id), { force: true });
			await storage.use((db) => db.run(sql`DELETE FROM asset WHERE id=${id}`));
		},
		/** Keep a still that the browser took from a video. */
		async setPoster(id: string, image: Buffer) {
			const asset = await read(id);
			if (!asset || shownAs(asset.type) !== "video")
				throw new Refused(404, "This video is not in Gallery.");
			if (!asset.preview && !(await storePreview(id, image)))
				throw new Refused(415, "The poster is not an image.");
		},
		/** The files of a job that can still be read and have the size they were saved with. */
		async unchanged(job: string) {
			const files = await storage.use((db) =>
				db.all<SavedFile>(sql`SELECT position, file, size FROM asset WHERE job=${job}`),
			);
			const sizes = await Promise.all(
				files.map(({ file }) =>
					access(join(folder, file), constants.R_OK)
						.then(() => stat(join(folder, file)))
						.then(
							({ size }) => size,
							() => null,
						),
				),
			);
			return files.filter(({ size }, index) => size === sizes[index]);
		},
		/**
		 * Download one result and add it to Gallery. The file is complete, flushed and in place before
		 * its row says so, and the same row marks the result as saved. A file with the same bytes as a
		 * known one is not added, and that one is returned as `same`.
		 */
		async save({ job, position, url, known }: ResultLink, signal: AbortSignal) {
			const partial = join(folder, `.${crypto.randomUUID()}.partial`);
			const stop = new AbortController();
			try {
				const download = await openDownload(url, {
					signal: AbortSignal.any([signal, stop.signal]),
					network,
				});
				const { size, sha256, head } = await writeFile(download.body, partial, {
					limit: maxResultBytes,
					size: download.size,
					disk,
					signal,
				});
				for (const same of known) {
					if (same.size !== size) continue;
					const now = await hashFile(join(folder, same.file), signal);
					if (now.size !== size) throw new Error("A saved file changed while it was compared.");
					if (now.sha256 === sha256) return { size, same };
				}
				const type = detectType(head);
				// Nothing here changes between attempts, so saving again after a crash replaces the same file.
				const name = basename(
					`${dateOf(job.endedAt ?? 0)} ${safeName(job.model)} ${job.id.replaceAll("-", "").slice(0, 12)} ${position + 1}.${extensionOf(type)}`,
				);
				// The name comes first, so the next start can finish a save that stops here.
				await storage.use((db) =>
					db.run(sql`UPDATE result SET file=${name} WHERE job=${job.id} AND position=${position}`),
				);
				await rename(partial, join(folder, name));
				await syncDirectory(folder);
				const id = await add(job, position, { file: name, type, size });
				if (shownAs(type) === "image") await storePreview(id, join(folder, name)).catch(() => {});
				return { size };
			} finally {
				stop.abort();
				await rm(partial, { force: true });
			}
		},
		/** Make the previews that a stopped process did not get to. */
		async completePreviews() {
			const rows = await storage.use((db) =>
				db.all<Asset>(sql`SELECT ${columns} FROM asset WHERE preview IS NULL AND missing=0
					AND type LIKE 'image/%'`),
			);
			for (const { id, file, type } of rows)
				if (shownAs(type) === "image") await storePreview(id, join(folder, file)).catch(() => {});
		},
	};
}
export type Gallery = Awaited<ReturnType<typeof createGallery>>;
