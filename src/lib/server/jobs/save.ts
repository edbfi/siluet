import { sql } from "drizzle-orm";
import { DiskFull } from "../files/disk";
import { FileError } from "../files/write-file";
import type { Gallery } from "../gallery";
import { DownloadError } from "../net/download";
import type { Storage } from "../storage/storage";
import type { Journal } from "./journal";
import { openLinks } from "./result-links";
import { changeJob, type Job } from "./table";
import { backoff, hour, minute, second } from "./timing";

/** Assumed for a result link when the provider does not say. */
const unstatedLinkMs = 24 * hour;

type Pending = { position: number; sealed: string; expiresAt: number | null };

/** The finished files, from the provider's links to Gallery. */
export function createSaving({
	storage,
	gallery,
	journal,
	now,
}: {
	storage: Storage;
	gallery: Gallery;
	journal: Journal;
	now: () => number;
}) {
	const { change, note } = journal;

	const saysGone = (error: unknown) =>
		error instanceof DownloadError && [401, 403, 404, 410].includes(error.status ?? 0);
	/** Whether the provider has really deleted the file. An early "not found" can still pass. */
	const isGone = (error: unknown, job: Job, { expiresAt }: Pending) =>
		saysGone(error) && now() >= (expiresAt ?? (job.endedAt ?? 0) + unstatedLinkMs);

	async function saveFile(job: Job, { position, sealed }: Pending, stop: AbortSignal) {
		const links = openLinks(storage, job.id, position, sealed);
		if (!links) throw new Error("A result link could not be read.");
		const { url, fallbackUrl } = links;
		try {
			return await gallery.save({ job, position, url }, stop);
		} catch (error) {
			if (!fallbackUrl || stop.aborted || error instanceof DiskFull) throw error;
			return await gallery.save({ job, position, url: fallbackUrl }, stop).catch((second) => {
				// The file is gone only when both addresses say so.
				throw saysGone(second) ? error : second;
			});
		}
	}

	function whyNotSaved(error: unknown) {
		if (error instanceof DiskFull) return error.message;
		if (error instanceof FileError && error.reason === "too-large")
			return "A file is larger than 2 GB. You can open its link in the details.";
		if (error instanceof DownloadError || error instanceof FileError)
			return "A file could not be downloaded.";
		return "A file could not be written.";
	}

	async function save(job: Job, stop: AbortSignal) {
		const pending = await storage.use((db) =>
			db.all<Pending>(sql`SELECT position, sealed, expires_at AS expiresAt FROM result
				WHERE job=${job.id} AND state='pending' ORDER BY position`),
		);
		let failure: unknown;
		for (const file of pending) {
			const began = performance.now();
			try {
				const { size } = await saveFile(job, file, stop);
				const ms = Math.round(performance.now() - began);
				note(
					job,
					"job.save",
					`Saved file ${file.position + 1} (${(size / 1e6).toFixed(1)} MB).`,
					"info",
					{ ms },
				);
			} catch (error) {
				if (stop.aborted) return;
				if (isGone(error, job, file))
					await storage.use((db) =>
						db.run(
							sql`UPDATE result SET state='gone' WHERE job=${job.id} AND position=${file.position}`,
						),
					);
				else failure = error;
				const code =
					error instanceof DownloadError || error instanceof FileError ? error.reason : "";
				note(job, "job.save", `File ${file.position + 1} could not be saved.`, "warning", { code });
			}
		}
		if (failure) {
			const attempts = job.attempts + 1;
			// Space can be freed at any time.
			const wait = failure instanceof DiskFull ? 30 * second : backoff(attempts, 5 * minute);
			const message = whyNotSaved(failure);
			return void (await change(job, {
				state: "not-saved",
				attempts,
				message,
				actAt: now() + wait,
			}));
		}
		await storage.transaction(async (tx) => {
			const left = await tx.all<{ state: string }>(
				sql`SELECT state FROM result WHERE job=${job.id} AND state<>'saved'`,
			);
			// The owner asked for a deleted file again while this ran, so it goes round once more.
			if (left.some(({ state }) => state === "pending"))
				return changeJob(tx, job.id, [job.state], { actAt: now() });
			const [files, them] = left.length === 1 ? ["a file", "it"] : [`${left.length} files`, "them"];
			const deleted = `The provider deleted ${files} before Siluet could save ${them}.`;
			return changeJob(
				tx,
				job.id,
				[job.state],
				left.length
					? { state: "not-saved", paused: 1, actAt: null, message: deleted }
					: { state: "done", attempts: 0, message: null, actAt: null },
			);
		});
	}

	return { save };
}
