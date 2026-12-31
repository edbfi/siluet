import { sql } from "drizzle-orm";
import { isAttachmentId } from "../../core/attachment";
import { type AttachmentReply, maxAttachmentBytes } from "../../core/contract";
import { DamagedFile } from "../crypto/stream";
import type { Diagnostics } from "../diagnostics";
import { type Disk, DiskFull } from "../files/disk";
import { openFolder } from "../files/encrypted-folder";
import { detectType } from "../files/file-type";
import { FileError, stallMs } from "../files/write-file";
import { oneAtATime } from "../one-at-a-time";
import { readPreference } from "../preferences";
import { Refused } from "../refused";
import type { Connection, Storage } from "../storage/storage";
import { cleanImage, TooManyPixels } from "./clean-image";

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
const columns = sql.raw("id, state, type, size, sha256, treatment");

export const attachmentsOf = (db: Pick<Connection, "all">, job: string) =>
	db.all<Attachment>(sql`SELECT ${columns} FROM attachment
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
	const files = await openFolder(storage, disk, "attachments");
	/** What the file is called on the disk. */
	const fileOf = (id: string) => id.slice(id.indexOf(":") + 1);

	/** The file is in place, so jobs that wait for it can go on. */
	const show = (id: string) =>
		storage.transaction(async (tx) => {
			await tx.run(sql`UPDATE attachment SET state='stored', used_at=${now()} WHERE id=${id}`);
			await tx.run(sql`UPDATE job SET act_at=${now()} WHERE state='uploading' AND paused=0
				AND id IN (SELECT job FROM job_attachment WHERE attachment=${id})`);
		});

	/** Finish or delete a file that a stopped process left half done. */
	async function settle({ id, state, size, sha256 }: Attachment) {
		if (state === "removed") return files.remove(fileOf(id));
		if (!size) return;
		// Its row stays, since a job may wait for it. The page then sends the file again.
		const file = await files.openWhole(fileOf(id), size, stopping, sha256).catch(async (error) => {
			if (error instanceof DamagedFile) await files.remove(fileOf(id));
			return noteDamage(error);
		});
		await file?.close();
		if (file) await show(id);
	}
	/** No single file may keep the studio from opening. */
	async function reconcile() {
		const rows = await storage.use((db) =>
			db.all<Attachment>(sql`SELECT ${columns} FROM attachment WHERE state<>'stored'`),
		);
		const present = await files.clear();
		for (const row of rows.filter(({ id }) => present.has(fileOf(id))))
			await settle(row).catch(() => {
				stopping.throwIfAborted();
				diagnostics.record({
					level: "warning",
					type: "attachment.unreadable",
					message: "A file for a request could not be read or deleted.",
				});
			});
	}
	await reconcile();

	function noteDamage(error: unknown) {
		if (!(error instanceof DamagedFile)) throw error;
		diagnostics.record({
			level: "warning",
			type: "attachment.damaged",
			message: "A file for a request is damaged and does not open.",
		});
		return null;
	}

	const receiving = new Map<string, number>();
	/** For a file and its row, which change together. */
	const inTurn = oneAtATime();
	/** Null until the file is in place. */
	const treatmentOf = async (id: string) =>
		(
			await storage.use((db) =>
				db.get<Pick<Attachment, "treatment">>(
					sql`SELECT treatment FROM attachment WHERE id=${id} AND state='stored'`,
				),
			)
		)?.treatment ?? null;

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
		const options = {
			limit: maxAttachmentBytes,
			signal: AbortSignal.any([signal, stopping]),
		};
		try {
			await using received = await files.write(fileOf(id), body, { ...options, size });
			const type = detectType(received.head);
			const [kind] = type.split("/");
			if (kind !== "image" && kind !== "video" && kind !== "audio")
				throw new Refused(415, `${name} is not an image, video or audio file.`);

			async function clean() {
				const read = async () => {
					options.signal.throwIfAborted();
					const file = await received.open();
					return file.bytes(maxAttachmentBytes).finally(file.close);
				};
				const image = await cleanImage(read, type).catch((error) => {
					const why =
						error instanceof TooManyPixels
							? `${name} is too large for Siluet to remove its metadata. The most is ${error.megapixels} megapixels${error.isAnimation ? ", with all frames counted together" : ""}. Make it smaller, or send it unchanged.`
							: `Siluet could not remove the metadata from ${name}. You can send it unchanged.`;
					throw new Refused(422, why, { uncleaned: true });
				});
				return files.write(fileOf(id), image, { ...options, size: image.length });
			}
			const isCleaned =
				kind === "image" &&
				!unchanged &&
				(await storage.use((db) => readPreference(db, "cleanImages")));
			await using cleaned = isCleaned ? await clean() : null;
			const file = cleaned ?? received;
			const treatment = isCleaned ? "cleaned" : "as-is";
			return await inTurn(async () => {
				options.signal.throwIfAborted();
				// The page may have sent it twice at once.
				const earlier = await treatmentOf(id);
				if (earlier) return { treatment: earlier };
				await storage.use((db) =>
					db.run(sql`INSERT INTO attachment (id, state, type, size, sha256, treatment, used_at)
						VALUES (${id}, 'awaited', ${type}, ${file.size}, ${file.sha256}, ${treatment}, ${now()})
						ON CONFLICT (id) DO UPDATE SET state='awaited', type=excluded.type, size=excluded.size,
							sha256=excluded.sha256, treatment=excluded.treatment, used_at=excluded.used_at`),
				);
				await file.place();
				await show(id);
				onStored();
				return { treatment };
			});
		} catch (error) {
			if (stopping.aborted) throw new Refused(409, "Siluet is locking. Try again after that.");
			if (error instanceof DiskFull) throw new Refused(409, error.message);
			if (!(error instanceof FileError)) throw error;
			if (error.reason === "too-large")
				throw new Refused(413, `${name} is too large. A file can have up to 100 MB.`);
			if (error.reason === "empty") throw new Refused(415, `${name} is empty.`);
			throw new Refused(400, `${name} did not arrive completely. Try again.`);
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
			const earlier = await treatmentOf(id);
			if (!body) throw new Refused(400, `${options.name} is empty.`);
			if (earlier) {
				// Read to the end, since a browser takes an early answer for a broken connection.
				await drain(body, options.signal);
				return { treatment: earlier };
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
		async open({ id, size, sha256 }: Attachment) {
			// Checked as a whole first, so that a provider never gets a part of it.
			const file = await files.openWhole(fileOf(id), size, stopping, sha256).catch(noteDamage);
			return file && { stream: file.stream, [Symbol.asyncDispose]: file.close };
		},
		/** Delete the files that neither a draft nor an unsent job uses. */
		sweep: () =>
			inTurn(async () => {
				const unused = await storage.use((db) =>
					db.all<{ id: string }>(sql`UPDATE attachment SET state='removed'
						WHERE state='stored' AND (released_at<=${now() - graceMs} OR used_at<=${now() - draftMs})
							AND id NOT IN (SELECT attachment FROM job_attachment WHERE job IN
								(SELECT id FROM job WHERE state IN ('uploading','waiting','submitting')))
						RETURNING id`),
				);
				const isOver = sql`state<>'stored' AND used_at<=${now() - forgetMs}
					AND id NOT IN (SELECT attachment FROM job_attachment)`;
				const over = await storage.use((db) =>
					db.all<{ id: string }>(sql`SELECT id FROM attachment WHERE ${isOver}`),
				);
				// A row goes last, since nothing else says that its file can be deleted.
				for (const { id } of [...unused, ...over]) await files.remove(fileOf(id));
				for (const { id } of over)
					await storage.use((db) =>
						db.run(sql`DELETE FROM attachment WHERE id=${id} AND ${isOver}`),
					);
			}),
	};
}
export type Attachments = Awaited<ReturnType<typeof createAttachments>>;
