import { sql } from "drizzle-orm";
import type { Driver } from "../../core/driver";
import { DiskFull } from "../files/disk";
import { FileError } from "../files/write-file";
import type { Gallery, SavedFile } from "../gallery";
import { DownloadError } from "../net/download";
import type { Storage } from "../storage/storage";
import type { Following } from "./follow";
import type { Journal } from "./journal";
import { type Links, openLinks, sealLinks } from "./result-links";
import { changeJob, type Job, readJob } from "./table";
import { backoff, hour, minute, second } from "./timing";

/** Assumed for a result link when the provider does not say. */
const unstatedLinkMs = 24 * hour;

/** Stored notices are recognized by this exact text. */
const cannotTell =
	"Siluet cannot tell whether every file of this job is saved, because its new links may be in another order. Compare your files with the links in the details while they last, and remove this job once you have every file.";

type Stored = { position: number; sealed: string; expiresAt: number | null };
type Pending = { position: number; links: Links | null; expiresAt: number | null };

/** The finished files, from the provider's links to Gallery. */
export function createSaving({
	storage,
	gallery,
	journal,
	renewLinks,
	now,
}: {
	storage: Storage;
	gallery: Gallery;
	journal: Journal;
	renewLinks: Following["renewLinks"];
	now: () => number;
}) {
	const { note } = journal;

	const saysGone = (error: unknown) =>
		error instanceof DownloadError && [401, 403, 404, 410].includes(error.status ?? 0);
	/** Whether the provider may have deleted the file by now. */
	const isOver = (job: Job, { expiresAt }: Pick<Pending, "expiresAt">) =>
		now() >= (expiresAt ?? (job.endedAt ?? 0) + unstatedLinkMs);

	async function saveFile(
		job: Job,
		position: number,
		{ url, fallbackUrl }: Links,
		known: readonly SavedFile[],
		stop: AbortSignal,
	) {
		try {
			return await gallery.save({ job, position, url, known }, stop);
		} catch (error) {
			if (!fallbackUrl || stop.aborted || error instanceof DiskFull) throw error;
			return await gallery
				.save({ job, position, url: fallbackUrl, known }, stop)
				.catch((second) => {
					// The file is gone only when both addresses say so.
					throw saysGone(second) ? error : second;
				});
		}
	}

	/** Give a saved file the link that led to it, and return the pending one with the other link. */
	function swapLinks(job: Job, pending: Pending & { links: Links }, saved: number) {
		return storage.transaction(async (tx) => {
			const other = await tx.get<Stored>(sql`SELECT position, sealed, expires_at AS expiresAt
				FROM result WHERE job=${job.id} AND position=${saved}`);
			const links = other && openLinks(storage, job.id, saved, other.sealed);
			if (!links) throw new Error("The link of a saved file does not open.");
			const swapped = { position: pending.position, links, expiresAt: other.expiresAt };
			for (const { position, links, expiresAt } of [swapped, { ...pending, position: saved }])
				await tx.run(sql`UPDATE result SET sealed=${sealLinks(storage, job.id, position, links)},
					expires_at=${expiresAt} WHERE job=${job.id} AND position=${position}`);
			return swapped;
		});
	}

	function whyNotSaved(error: unknown) {
		if (error instanceof DiskFull) return error.message;
		if (error instanceof FileError && error.reason === "too-large")
			return "A file is larger than 2 GB. You can open its link in the details.";
		if (error instanceof DownloadError || error instanceof FileError)
			return "A file could not be downloaded.";
		return "A file could not be written.";
	}

	async function save(job: Job, driver: Driver, stop: AbortSignal) {
		const stored = await storage.use((db) =>
			db.all<Stored & { state: string }>(
				sql`SELECT position, sealed, expires_at AS expiresAt, state FROM result
					WHERE job=${job.id} ORDER BY position`,
			),
		);
		const files: Pending[] = stored
			.filter(({ state }) => state === "pending")
			.map(({ position, sealed, expiresAt }) => ({
				position,
				expiresAt,
				links: openLinks(storage, job.id, position, sealed),
			}));
		// They were sealed with a key that is lost, so trying them again would never help.
		const closed = files.filter(({ links }) => !links);
		const refusal = closed.length ? await renewLinks(job, driver, stop) : null;
		// Still due, now with links that open, or put off until the provider may be asked.
		if (closed.length && !refusal) return;
		// Links that were renewed can be in another order, so one of them may lead to a saved file.
		const isRenewed = (job.answeredAt ?? 0) > (job.endedAt ?? 0);
		let known = isRenewed ? await gallery.unchanged(job.id) : [];
		// Without a saved file to compare with, its link is not recognized and may be saved as another
		// file. The notice stays, since later nothing shows which file that was.
		let isUnsure = !!job.notice?.includes(cannotTell);
		const isKnown = (position: number) => known.some((file) => file.position === position);
		if (
			isRenewed &&
			!isUnsure &&
			files.some(({ links }) => links) &&
			stored.some(({ state, position }) => state === "saved" && !isKnown(position))
		) {
			isUnsure = true;
			const notice = [job.notice, cannotTell].filter(Boolean).join(" ");
			await journal.change(job, { notice });
		}
		let failure: unknown;
		// A dead link can also be the one of a saved file, and then another link leads to the missing one.
		let hasDeadLink = stored.some(({ state }) => state === "gone");
		const ended: number[] = [];
		for (const { links, ...file } of files) {
			if (!links) continue;
			const began = performance.now();
			try {
				const { size, same } = await saveFile(job, file.position, links, known, stop);
				if (same) {
					// That file has its link now. If another link leads to the same bytes, it is another file.
					known = known.filter((other) => other !== same);
					files.push(await swapLinks(job, { ...file, links }, same.position));
					continue;
				}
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
				if (saysGone(error)) hasDeadLink = true;
				// An early "not found" can still pass.
				if (saysGone(error) && isOver(job, file)) ended.push(file.position);
				else failure = error;
				const code =
					error instanceof DownloadError || error instanceof FileError ? error.reason : "";
				note(job, "job.save", `File ${file.position + 1} could not be saved.`, "warning", { code });
			}
		}
		const isWaiting = refusal?.passing && closed.some((file) => !isOver(job, file));
		await storage.transaction(async (tx) => {
			// The owner chose Save now while this ran, so it goes round once more.
			if ((await readJob(tx, job.id))?.actAt !== job.actAt) return;
			for (const position of ended)
				await tx.run(
					sql`UPDATE result SET state='gone' WHERE job=${job.id} AND position=${position}`,
				);
			if (failure || isWaiting) {
				const attempts = job.attempts + 1;
				// Space can be freed at any time.
				const wait = failure instanceof DiskFull ? 30 * second : backoff(attempts, 5 * minute);
				const reason = failure ? whyNotSaved(failure) : refusal?.message;
				const unclear = hasDeadLink && known.length > 0 && !isUnsure && cannotTell;
				const message = [reason, unclear].filter(Boolean).join(" ");
				const changes = { attempts, message, actAt: now() + wait };
				return changeJob(tx, job.id, [job.state], { state: "not-saved", ...changes });
			}
			const left = await tx.all<{ state: string }>(
				sql`SELECT state FROM result WHERE job=${job.id} AND state<>'saved'`,
			);
			if (!refusal && left.some(({ state }) => state === "pending")) return;
			const gone = left.filter(({ state }) => state === "gone").length;
			const [what, them] = gone === 1 ? ["a file", "it"] : [`${gone} files`, "them"];
			const mayBeSavedFile = gone > 0 && (known.length > 0 || isUnsure);
			const deleted =
				gone &&
				`The provider deleted ${what} ${mayBeSavedFile ? "of this job" : `before Siluet could save ${them}`}.`;
			const unsure = mayBeSavedFile && !isUnsure && cannotTell;
			const message = [deleted, refusal?.message, unsure].filter(Boolean).join(" ") || null;
			return changeJob(
				tx,
				job.id,
				[job.state],
				left.length || isUnsure
					? { state: "not-saved", paused: 1, actAt: null, message }
					: { state: "done", attempts: 0, message: null, actAt: null },
			);
		});
	}

	return { save };
}
