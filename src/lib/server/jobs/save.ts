import { sql } from "drizzle-orm";
import { DiskFull } from "../files/disk";
import { FileError } from "../files/write-file";
import type { Gallery } from "../gallery";
import { DownloadError } from "../net/download";
import type { Storage } from "../storage/storage";
import type { Journal } from "./journal";
import { type Links, openLinks } from "./result-links";
import { changeJob, type Job, readJob } from "./table";
import { backoff, hour, minute, second } from "./timing";

/** Assumed for a result link when the provider does not say. */
const unstatedLinkMs = 24 * hour;

/** The finished files, from the provider's links to Gallery. */
export function createSaving({
	storage,
	gallery,
	journal,
	now,
}: {
	storage: Storage;
	gallery: Pick<Gallery, "save">;
	journal: Journal;
	now: () => number;
}) {
	const { note } = journal;

	const saysGone = (error: unknown) =>
		error instanceof DownloadError && [401, 403, 404, 410].includes(error.status ?? 0);
	/** Whether the provider may have deleted the file by now. */
	const isOver = (job: Job, expiresAt: number | null) =>
		now() >= (expiresAt ?? (job.endedAt ?? 0) + unstatedLinkMs);

	async function saveFile(
		job: Job,
		position: number,
		{ url, fallbackUrl }: Links,
		stop: AbortSignal,
	) {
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
		const files = await storage.use((db) =>
			db.all<{ position: number; sealed: string; expiresAt: number | null }>(
				sql`SELECT position, sealed, expires_at AS expiresAt FROM result
					WHERE job=${job.id} AND state='pending' ORDER BY position`,
			),
		);
		let failure: unknown;
		const ended: number[] = [];
		for (const { position, sealed, expiresAt } of files) {
			const links = openLinks(storage, job.id, position, sealed);
			if (!links) throw new Error("A stored link does not open.");
			const began = performance.now();
			try {
				const saved = await saveFile(job, position, links, stop);
				if (!saved) continue;
				const ms = Math.round(performance.now() - began);
				note(
					job,
					"job.save",
					`Saved file ${position + 1} (${(saved.size / 1e6).toFixed(1)} MB).`,
					"info",
					{ ms },
				);
			} catch (error) {
				if (stop.aborted) return;
				// An early "not found" can still pass.
				if (saysGone(error) && isOver(job, expiresAt)) ended.push(position);
				else failure = error;
				const code =
					error instanceof DownloadError || error instanceof FileError ? error.reason : "";
				note(job, "job.save", `File ${position + 1} could not be saved.`, "warning", { code });
			}
		}
		await storage.transaction(async (tx) => {
			// The owner chose Save now while this ran, so it goes round once more.
			if ((await readJob(tx, job.id))?.actAt !== job.actAt) return;
			for (const position of ended)
				await tx.run(
					sql`UPDATE result SET state='gone'
						WHERE job=${job.id} AND position=${position} AND state='pending'`,
				);
			if (failure) {
				const attempts = job.attempts + 1;
				// Space can be freed at any time.
				const wait = failure instanceof DiskFull ? 30 * second : backoff(attempts, 5 * minute);
				const changes = { attempts, message: whyNotSaved(failure), actAt: now() + wait };
				return changeJob(tx, job.id, [job.state], { state: "not-saved", ...changes });
			}
			const { gone } = (await tx.get<{ gone: number }>(
				sql`SELECT count(*) AS gone FROM result WHERE job=${job.id} AND state='gone'`,
			)) ?? { gone: 0 };
			const [what, them] = gone === 1 ? ["a file", "it"] : [`${gone} files`, "them"];
			return changeJob(
				tx,
				job.id,
				[job.state],
				gone
					? {
							state: "not-saved",
							paused: 1,
							actAt: null,
							message: `The provider deleted ${what} before Siluet could save ${them}.`,
						}
					: { state: "done", attempts: 0, message: null, actAt: null },
			);
		});
	}

	return { save };
}
