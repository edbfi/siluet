import { automaticDue, cycleSpan, type ImageJob } from "../../db/image-job-store";
import type { Installation, StudioDatabase } from "../../db/installation";
import { automaticPairAt } from "../../db/pair-status";
import { queryWindowEnd } from "../../db/provider-gate";
import { nextCheckAt } from "../../db/status-cycle";
import { maxTimerMs, type scheduleReadTimer } from "./polling";
import { pollCadence } from "./providers/cadence";

type Entry = { cancel?: () => void; start?: number; at?: number };

// Wait out one query window, then slow to the ordinary interval. Like ordinary
// polling, retries have no count limit but rest and end with the status cycle.
// If the job itself cannot be loaded, keep the same pace until a lookup succeeds.
function retryAt(job: ImageJob | undefined, now: number, delay: number) {
	if (!job) return now + delay;
	const due = automaticDue(job, now);
	return due === null ? null : nextCheckAt(cycleSpan(job), due, now, now + delay);
}

// Direct tests and the polling archive can supply a timer. The paired reader
// checks admission itself. A stale wake must never start ordinary polling.
export function pairPolling<T>(
	installation: Installation,
	now: () => number,
	timer: typeof scheduleReadTimer,
	enabled: () => boolean,
	supervise: <R>(work: Promise<R>) => Promise<R>,
	inFlight: Map<string, Promise<T | null | "save-cancelled">>,
	get: (id: string) => Promise<ImageJob | undefined>,
	readable: (job: ImageJob, db: Pick<StudioDatabase, "get">) => Promise<boolean>,
	read: (
		job: ImageJob,
		since: number,
		clock: () => number,
		live: () => boolean,
		sent: () => void,
	) => Promise<void>,
) {
	const entries = new Map<string, Entry>();
	function stop(id: string) {
		const entry = entries.get(id);
		entries.delete(id);
		entry?.cancel?.();
	}
	function arm(id: string, floor = now(), after?: number | null, last = 0): Promise<void> {
		stop(id);
		if (!enabled() || !Number.isSafeInteger(floor)) return Promise.resolve();
		const entry: Entry = {};
		entries.set(id, entry);
		const current = () => entries.get(id) === entry && enabled();
		const discard = () => {
			if (entries.get(id) === entry) stop(id);
		};
		async function schedule() {
			let job: ImageJob | undefined;
			let checked = floor;
			let due: number | null = null;
			try {
				job = await get(id);
				if (!job || !current()) return discard();
				const pair = job;
				checked = now();
				if (!Number.isSafeInteger(checked) || checked < floor) return discard();
				due = await installation.use(async (db) => {
					const at = await automaticPairAt(db, pair, checked);
					return at !== null && current() && (await readable(pair, db)) ? at : null;
				});
				if (due === null) return discard();
			} catch {
				// A check that threw refused nothing. Only a completed check can stop the timer.
			}
			const start = now();
			if (!current() || !Number.isSafeInteger(start) || start < checked) return discard();
			let at = due === null ? null : Math.max(start, due);
			let retry = 0;
			if (at === null || (at === start && after === null)) {
				retry = Math.min(pollCadence.toapis.initial, last * 2 || queryWindowEnd(start) - start);
				at = retryAt(job, start, retry);
				if (at === null) return discard();
			} else if (at === start && after != null && (job?.next_read_at ?? 0) <= after)
				// A dispatched read must advance the due time before another can follow.
				return discard();
			const wait = Math.min(maxTimerMs, at - start);
			entry.start = start;
			entry.at = start + wait;
			entry.cancel = timer(() => supervise(tick(start, wait, retry).catch(discard)), wait);
		}
		async function tick(start: number, delay: number, retry: number) {
			if (!entry.cancel) return;
			if (!current()) return discard();
			const cancel = entry.cancel;
			entry.cancel = undefined;
			cancel();
			const time = now();
			if (!Number.isSafeInteger(time) || time < start || (delay > 0 && time === start))
				return discard();
			const key = `pair:${id}`;
			const busy = inFlight.get(key);
			if (busy) {
				await busy.catch(() => {});
				if (current()) await arm(id, time);
				else discard();
				return;
			}
			let sent = false;
			// Keep the settlement clock visible through re-arming. The reader
			// still accounts for provider holds even if the reply clock regresses.
			let latest = time;
			function clock() {
				const value = now();
				latest = Number.isSafeInteger(value) && value >= latest ? value : Infinity;
				return value;
			}
			const run = async () => {
				const job = await get(id);
				if (job && current() && (job.state === "waiting" || job.state === "running"))
					await read(job, time, clock, current, () => {
						sent = true;
					});
			};
			const result = () => (sent ? null : ("save-cancelled" as const));
			// A Refresh that joined a sent read sees its failure. The timer continues.
			const flight = run()
				.then(result, (error) => {
					if (sent) throw error;
					return result();
				})
				.finally(() => inFlight.delete(key));
			inFlight.set(key, flight);
			await flight.catch(() => {});
			if (current()) await arm(id, latest, sent ? time : null, sent ? 0 : retry);
			else discard();
		}
		return supervise(schedule().catch(discard));
	}
	return {
		arm,
		state(id: string, at: number): "checking" | number | null {
			if (!enabled() || !Number.isSafeInteger(at)) return null;
			const entry = entries.get(id);
			if (entry?.start !== undefined && at < entry.start) return null;
			if (inFlight.has(`pair:${id}`) || (entry && !entry.cancel)) return "checking";
			return entry?.at !== undefined && Number.isSafeInteger(entry.at) && entry.at <= 8.64e15
				? entry.at
				: null;
		},
		close() {
			for (const id of entries.keys()) stop(id);
		},
	};
}
