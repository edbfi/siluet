import { sql } from "drizzle-orm";
import type { Driver } from "../../core/driver";
import type { Diagnostics } from "../diagnostics";
import type { Gallery } from "../gallery";
import type { Network } from "../net/network";
import type { ProviderKeys } from "../provider-keys";
import type { Retention } from "../retention";
import type { Storage } from "../storage/storage";
import type { Attachments } from "./attachments";
import { createFollowCharge } from "./charges";
import { createFollowing } from "./follow";
import { createJournal } from "./journal";
import type { KeyRefusals } from "./key-refusals";
import { createPreparation } from "./prepare";
import { createQuote } from "./quote";
import type { Requests } from "./requests";
import { createSaving } from "./save";
import { createStatusRequests } from "./status-requests";
import { createSubmission } from "./submit";
import { type Job, readJobs } from "./table";
import { clamp, hour, minute, second } from "./timing";
import type { Uploads } from "./uploads";

/** Files saved at the same time. */
const maxSaving = 3;
const housekeepingMs = 5 * minute;
/** A charge can be due while the same job saves its files. */
const chargeKey = (id: string) => `${id} charge`;

type Dependencies = {
	storage: Storage;
	drivers: readonly Driver[];
	keys: Pick<ProviderKeys, "credential">;
	refusals: Pick<KeyRefusals, "note">;
	requests: Pick<Requests, "read" | "readToSend" | "keepMessage" | "inTurn" | "forget" | "sweep">;
	attachments: Pick<Attachments, "isReceiving" | "sweep">;
	uploads: Pick<Uploads, "ensure" | "link" | "sweep">;
	gallery: Pick<Gallery, "save" | "finish">;
	diagnostics: Diagnostics;
	retention: Pick<Retention, "step" | "close">;
	network?: Network;
	now: () => number;
	/** Whether there is time left to wait for the answer to a submission. */
	maySubmit: () => boolean;
	/**
	 * Aborts when Siluet stops, before `close` is called. Submissions get longer, since a lost reply
	 * cannot be repeated.
	 */
	signal: AbortSignal;
};

/**
 * Moves every job from Send to Gallery. What to do next is always in the database, so a restart goes on
 * where this process stopped.
 */
export function createWorker(dependencies: Dependencies) {
	const { storage, drivers, requests, attachments, uploads, gallery, diagnostics, now, signal } =
		dependencies;
	const { maySubmit } = dependencies;
	const driverOf = (job: Job) => drivers.find(({ id }) => id === job.provider);
	const replies = new AbortController();
	const closed = new AbortController();
	const shared = {
		...dependencies,
		journal: createJournal(dependencies),
		quote: createQuote(dependencies),
		status: createStatusRequests(dependencies),
	};
	const preparation = createPreparation(shared);
	const { submit, loseReply } = createSubmission({
		...shared,
		preparation,
		replies: replies.signal,
		closed: closed.signal,
	});
	const followCharge = createFollowCharge(shared);
	const { check, lookUp } = createFollowing(shared);
	const { save } = createSaving(shared);

	type Work = { stop: AbortController; saving: boolean; sending: boolean; done: Promise<void> };
	const busy = new Map<string, Work>();
	/** Files that a stopped process left unfinished. */
	let finishing: Promise<void> | undefined;
	/** Jobs whose step failed for a reason nobody foresaw, and when each may go on. */
	const held = new Map<string, number>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let turning: Promise<void> | undefined;
	let again = false;
	let closing = false;
	/** How many changes of the password or recovery key are under way. No submission starts meanwhile. */
	let pauses = 0;
	const isStopping = () => closing || signal.aborted;
	let housekeepingAt = 0;

	async function step(job: Job, driver: Driver, forCharge: boolean, stop: AbortSignal) {
		if (forCharge) return followCharge(job, driver);
		switch (job.state) {
			case "uploading":
				return preparation.upload(job, driver);
			case "waiting":
				return submit(job, driver);
			case "running":
			case "needs-input":
				return check(job, driver);
			case "uncertain":
				return lookUp(job, driver);
			case "saving":
			case "not-saved":
				return save(job, stop);
		}
	}

	function begin(key: string, job: Job, forCharge: boolean) {
		const driver = driverOf(job);
		if (!driver) return void held.set(key, now() + hour);
		const stop = new AbortController();
		const done = step(job, driver, forCharge, AbortSignal.any([signal, stop.signal]))
			.catch(() => {
				if (isStopping()) return;
				held.set(key, now() + 30 * second);
				diagnostics.record({
					level: "error",
					type: "job.step",
					message: `Siluet could not go on with a job (${job.state}). It tries again.`,
					provider: job.provider,
					job: job.id,
				});
			})
			.finally(() => {
				busy.delete(key);
				wake();
			});
		busy.set(key, {
			stop,
			saving: !forCharge && isSaving(job),
			sending: !forCharge && isSending(job),
			done,
		});
	}
	const isSending = ({ state }: Job) => state === "waiting";
	const isSaving = ({ state }: Job) => state === "saving" || state === "not-saved";

	async function turn() {
		const time = now();
		for (const [key, until] of held) if (until <= time) held.delete(key);
		const due = await storage.use(async (db) => [
			// Files first, since their links run out. Then in the order they were sent.
			...(
				await readJobs(
					db,
					sql`act_at<=${time} AND paused=0 AND claimed_by IS NULL
					ORDER BY state NOT IN ('saving','not-saved'), created_at, position`,
				)
			).map((job) => ({ key: job.id, job, forCharge: false })),
			...(await readJobs(db, sql`charge_at<=${time} ORDER BY charge_at`)).map((job) => ({
				key: chargeKey(job.id),
				job,
				forCharge: true,
			})),
		]);
		for (const { key, job, forCharge } of due) {
			if (isStopping()) return;
			if (busy.has(key) || held.has(key)) continue;
			if (!forCharge && isSending(job) && (pauses || !maySubmit())) continue;
			if (!forCharge && isSaving(job)) {
				const saving = [...busy.values()].filter((work) => work.saving).length;
				if (saving >= maxSaving) continue;
			}
			begin(key, job, forCharge);
		}
		if (time >= housekeepingAt) {
			housekeepingAt = time + housekeepingMs;
			await Promise.all([
				attachments.sweep(),
				uploads.sweep(),
				requests.sweep(),
				diagnostics.prune(),
			]);
		}
		if (!isStopping() && (await dependencies.retention.step())) wake();
		const next = await storage.use((db) =>
			db.get<{ at: number | null }>(sql`SELECT min(at) AS at FROM (
				SELECT min(act_at) AS at FROM job WHERE act_at>${time} AND paused=0
				UNION ALL SELECT min(charge_at) FROM job WHERE charge_at>${time})`),
		);
		const soonest = Math.min(next?.at ?? housekeepingAt, housekeepingAt, ...held.values());
		clearTimeout(timer);
		if (!isStopping()) timer = setTimeout(wake, clamp(soonest - now(), 50, housekeepingMs)).unref();
	}

	/** Look for work now. Turns never overlap. */
	function wake() {
		if (isStopping()) return;
		if (turning) {
			again = true;
			return;
		}
		turning = turn()
			.catch(() => {
				clearTimeout(timer);
				if (!isStopping()) timer = setTimeout(wake, 5 * second).unref();
			})
			.finally(() => {
				turning = undefined;
				if (!again) return;
				again = false;
				wake();
			});
	}

	return {
		/** Settle what the last process left behind, then begin. */
		async start() {
			await requests.sweep();
			await storage.transaction(async (tx) => {
				for (const job of await readJobs(tx, sql`state='submitting'`))
					await loseReply(tx, job, driverOf(job));
			});
			const unsent = await storage.use((db) => readJobs(db, sql`state IN ('uploading','waiting')`));
			for (const job of unsent) {
				// One that cannot be read now is tried again when the job is due.
				const lost = await requests.readToSend(job).then(
					(input) => !input,
					() => false,
				);
				if (lost) await preparation.giveUpForgotten(job);
			}
			if (isStopping()) return;
			finishing = gallery
				.finish()
				.catch(() => {})
				.finally(() => {
					finishing = undefined;
					wake();
				});
			wake();
		},
		wake,
		/** Whether it still finishes files that a stopped process left, which can bring back a job. */
		isFinishingFiles: () => finishing !== undefined,
		/** Stop working on a job that was removed. */
		drop(id: string) {
			for (const key of [id, chargeKey(id)]) {
				busy.get(key)?.stop.abort();
				held.delete(key);
			}
		},
		/** Do everything that is due at the current time. */
		async settled() {
			wake();
			for (;;) {
				if (turning) await turning;
				else if (busy.size) await Promise.race([...busy.values()].map(({ done }) => done));
				else if (finishing) await finishing;
				else return;
			}
		},
		/**
		 * Start no submission, and wait until those under way have recorded their answer. Answers what
		 * ends the pause, or null if that took longer than `replyMs` or Siluet stops.
		 */
		async pauseSubmissions(replyMs: number) {
			pauses++;
			const resume = () => {
				pauses--;
				wake();
			};
			const { promise: tooLate, resolve } = Promise.withResolvers<false>();
			const giveUp = () => resolve(false);
			const timer = setTimeout(giveUp, replyMs);
			signal.addEventListener("abort", giveUp);
			if (signal.aborted) giveUp();
			const sending = [...busy.values()].filter((work) => work.sending).map(({ done }) => done);
			const areAnswered = await Promise.race([Promise.all(sending).then(() => true), tooLate]);
			clearTimeout(timer);
			signal.removeEventListener("abort", giveUp);
			if (areAnswered) return resume;
			resume();
			return null;
		},
		/** Finish what is running. A submission may wait this long for its reply. */
		async close(replyMs: number) {
			closing = true;
			clearTimeout(timer);
			await turning;
			await dependencies.retention.close();
			const running = Promise.all([finishing, ...[...busy.values()].map(({ done }) => done)]);
			const { promise: tooLate, resolve } = Promise.withResolvers<void>();
			const timers = [
				setTimeout(() => replies.abort(), replyMs),
				setTimeout(resolve, replyMs + second),
			];
			await Promise.race([running, tooLate]);
			for (const late of timers) clearTimeout(late);
			closed.abort();
		},
	};
}
export type Worker = ReturnType<typeof createWorker>;
