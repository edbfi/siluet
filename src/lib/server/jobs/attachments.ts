import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { isAttachmentId } from "../../core/attachment";
import { type AttachmentReply, maxAttachmentBytes } from "../../core/contract";
import type { Diagnostics } from "../diagnostics";
import { type Disk, DiskFull } from "../files/disk";
import { detectType } from "../files/file-type";
import { FileError, stallMs, writeFile } from "../files/write-file";
import { readPreference } from "../preferences";
import { Refused } from "../refused";
import { syncDirectory } from "../storage/directory-sync";
import type { Connection, Storage } from "../storage/storage";
import { cleanImage } from "./clean-image";

/** A Send can arrive just after its draft let go of a file. */
const graceMs = 60_000;
/** How long a draft that was never closed keeps its files. */
const draftMs = 7 * 86_400_000;
const forgetMs = 30 * 86_400_000;

export type Attachment = {
	id: string;
	state: "awaited" | "stored" | "removed";
	type: string;
	size: number;
	sha256: string;
	treatment: AttachmentReply["treatment"];
};

export const attachmentsOf = (db: Pick<Connection, "all">, job: string) =>
	db.all<Attachment>(sql`SELECT id, state, type, size, sha256, treatment FROM attachment
		WHERE id IN (SELECT attachment FROM job_attachment WHERE job=${job}) ORDER BY id`);

/** Local files on their way to a provider, prepared once and kept while a draft or unsent job needs them. */
export async function createAttachments({
	storage,
	disk,
	diagnostics,
	now,
	onStored,
	signal: stopping,
}: {
	storage: Storage;
	disk: Disk;
	diagnostics: Diagnostics;
	now: () => number;
	/** A file arrived that jobs may be waiting for. */
	onStored: () => void;
	/** Aborts when the studio ends. */
	signal: AbortSignal;
}) {
	const folder = join(storage.directory, "attachments");
	await mkdir(folder, { recursive: true, mode: 0o700 });
	const pathOf = (id: string) => join(folder, id.slice(id.indexOf(":") + 1));
	// Whatever a stopped process left half done.
	const known = await storage.use((db) =>
		db.all<{ id: string }>(sql`SELECT id FROM attachment WHERE state='stored'`),
	);
	const wanted = new Set(known.map(({ id }) => pathOf(id)));
	for (const name of await readdir(folder))
		if (!wanted.has(join(folder, name))) await rm(join(folder, name), { force: true });

	const receiving = new Map<string, number>();
	/** Large images need much memory, so one is cleaned at a time. */
	let cleaning: Promise<unknown> = Promise.resolve();

	/** Read a body that nobody needs, for as long as it keeps coming. */
	async function drain(body: ReadableStream<Uint8Array>, signal: AbortSignal) {
		const stalled = new AbortController();
		const timer = setTimeout(() => stalled.abort(), stallMs);
		const stop = AbortSignal.any([signal, stopping, stalled.signal]);
		const nowhere = new WritableStream({ write: () => void timer.refresh() });
		await body.pipeTo(nowhere, { signal: stop }).catch(() => {});
		clearTimeout(timer);
	}

	async function store(
		id: string,
		body: ReadableStream<Uint8Array>,
		{
			name,
			size,
			unchanged,
			signal,
		}: { name: string; size: number | null; unchanged: boolean; signal: AbortSignal },
	): Promise<AttachmentReply> {
		const partial = `${pathOf(id)}.${crypto.randomUUID()}.partial`;
		const cleaned = `${partial}.cleaned.partial`;
		try {
			let written = await writeFile(body, partial, {
				limit: maxAttachmentBytes,
				size,
				disk,
				signal: AbortSignal.any([signal, stopping]),
			});
			const type = detectType(written.head);
			const [kind] = type.split("/");
			if (kind !== "image" && kind !== "video" && kind !== "audio")
				throw new Refused(415, `${name} is not an image, video or audio file.`);
			const clean =
				kind === "image" &&
				!unchanged &&
				(await storage.use((db) => readPreference(db, "cleanImages")));
			if (clean) {
				using _space = disk.reserve(written.size);
				const work = cleaning.then(() => cleanImage(partial, type, cleaned));
				cleaning = work.catch(() => {});
				await work.catch(() => {
					throw new Refused(
						422,
						`Siluet could not remove the metadata from ${name}. You can send it unchanged.`,
						{ uncleaned: true },
					);
				});
				const copy = Bun.file(cleaned);
				if (copy.size > maxAttachmentBytes) throw new FileError("too-large");
				const hash = new Bun.CryptoHasher("sha256");
				for await (const chunk of copy.stream()) hash.update(chunk);
				written = { ...written, size: copy.size, sha256: hash.digest("hex") };
			}
			await rename(clean ? cleaned : partial, pathOf(id));
			await syncDirectory(folder);
			const treatment = clean ? "cleaned" : "as-is";
			await storage.transaction(async (tx) => {
				await tx.run(sql`INSERT INTO attachment (id, state, type, size, sha256, treatment, used_at)
					VALUES (${id}, 'stored', ${type}, ${written.size}, ${written.sha256}, ${treatment}, ${now()})
					ON CONFLICT (id) DO UPDATE SET state='stored', type=excluded.type, size=excluded.size,
						sha256=excluded.sha256, treatment=excluded.treatment, used_at=excluded.used_at`);
				await tx.run(sql`UPDATE job SET act_at=${now()} WHERE state='uploading' AND paused=0
					AND id IN (SELECT job FROM job_attachment WHERE attachment=${id})`);
			});
			onStored();
			return { treatment };
		} catch (error) {
			if (stopping.aborted) throw new Refused(409, "Siluet is locking. Try again after that.");
			if (error instanceof DiskFull) throw new Refused(409, error.message);
			if (!(error instanceof FileError)) throw error;
			if (error.reason === "too-large")
				throw new Refused(413, `${name} is too large. A file can have up to 100 MB.`);
			if (error.reason === "empty") throw new Refused(415, `${name} is empty.`);
			throw new Refused(400, `${name} did not arrive completely. Try again.`);
		} finally {
			await rm(partial, { force: true });
			await rm(cleaned, { force: true });
		}
	}

	return {
		/** Take a file from the page. The same ID again answers as before and keeps the first file. */
		async receive(
			id: string,
			body: ReadableStream<Uint8Array> | null,
			options: { name: string; size: number | null; unchanged: boolean; signal: AbortSignal },
		): Promise<AttachmentReply> {
			if (!isAttachmentId(id)) throw new Refused(400, "This file cannot be added.");
			const earlier = await storage.use((db) =>
				db.get<{ treatment: AttachmentReply["treatment"] }>(
					sql`SELECT treatment FROM attachment WHERE id=${id} AND state='stored'`,
				),
			);
			if (!body) throw new Refused(400, `${options.name} is empty.`);
			if (earlier) {
				// Read to the end, since a browser takes an early answer for a broken connection.
				await drain(body, options.signal);
				return { treatment: earlier.treatment };
			}
			receiving.set(id, (receiving.get(id) ?? 0) + 1);
			try {
				return await store(id, body, options);
			} catch (error) {
				if (!(error instanceof Refused) || error.status !== 422)
					diagnostics.record({
						level: "warning",
						type: "attachment.receive",
						message: "Siluet could not take a file from the page.",
					});
				throw error;
			} finally {
				const left = (receiving.get(id) ?? 1) - 1;
				if (left) receiving.set(id, left);
				else receiving.delete(id);
			}
		},
		/** The draft no longer uses the file. Jobs that were sent before may still need it. */
		release: (id: string) =>
			storage.use((db) =>
				db.run(
					sql`UPDATE attachment SET released_at=${now()} WHERE id=${id} AND released_at IS NULL`,
				),
			),
		isReceiving: (id: string) => receiving.has(id),
		/** The prepared file, or null when it is gone or damaged. */
		async open({ id, size }: Attachment) {
			const file = Bun.file(pathOf(id));
			return (await file.exists()) && file.size === size ? file : null;
		},
		/** Delete the files that neither a draft nor an unsent job uses. */
		async sweep() {
			const unused = await storage.transaction(async (tx) => {
				const rows = await tx.all<{ id: string }>(sql`UPDATE attachment SET state='removed'
					WHERE state='stored' AND (released_at<=${now() - graceMs} OR used_at<=${now() - draftMs})
						AND id NOT IN (SELECT attachment FROM job_attachment WHERE job IN
							(SELECT id FROM job WHERE state IN ('uploading','waiting','submitting')))
					RETURNING id`);
				await tx.run(sql`DELETE FROM attachment WHERE state<>'stored' AND used_at<=${now() - forgetMs}
					AND id NOT IN (SELECT attachment FROM job_attachment)`);
				return rows;
			});
			for (const { id } of unused) await rm(pathOf(id), { force: true });
		},
	};
}
export type Attachments = Awaited<ReturnType<typeof createAttachments>>;
