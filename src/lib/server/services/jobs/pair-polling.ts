import { automaticDue, cycleSpan, type ImageJob } from "../../db/image-job-store";
import type { Installation, StudioDatabase } from "../../db/installation";
import { automaticPairAt } from "../../db/pair-status";
import { queryWindow } from "../../db/provider-gate";
import { type CycleSpan, nextCheckAt } from "../../db/status-cycle";
import { maxTimerMs, type scheduleReadTimer } from "./polling";
import { pollCadence } from "./providers/cadence";

type Entry = { cancel?: () => void; start?: number; at?: number };

const validTime = (at: number) => Number.isSafeInteger(at) && at >= 0 && at <= 8.64e15;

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
	// A pair keeps its last known cycle, so its cutoff still holds if the job cannot be read.
	const cycles = new Map<string, CycleSpan>();
	async function load(id: string) {
		const job = await get(id);
		if (job) cycles.set(id, cycleSpan(job));
		return job;
	}
	function stop(id: string) {
		const entry = entries.get(id);
		entries.delete(id);
		entry?.cancel?.();
	}
	function arm(id: string, floor = now(), after?: number | null, last = 0): Promise<void> {
		stop(id);
		if (!enabled() || !validTime(floor)) return Promise.resolve();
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
				job = await load(id);
				if (!job || !current()) return discard();
				const pair = job;
				checked = now();
				if (!validTime(checked) || checked < floor) return discard();
				due = await installation.use(async (db) => {
					const at = await automaticPairAt(db, pair, checked);
					return at !== null && current() && (await readable(pair, db)) ? at : null;
				});
				if (due === null) return discard();
			} catch {
				// A check that threw refused nothing. Only a completed check can stop the timer.
			}
			const start = now();
			if (!current() || !validTime(start) || start < checked) return discard();
			let at = due === null ? null : Math.max(start, due);
			let retry = 0;
			if (at === null || (at === start && after === null)) {
				// Wait out one query window, then slow to the base ToAPIs interval. Like ordinary
				// polling, retries have no count limit but rest and end with the status cycle.
				retry = Math.min(pollCadence.toapis.initial, last * 2 || queryWindow.span);
				const cycle = cycles.get(id);
				const stored = job ? automaticDue(job, start) : 0;
				at = cycle ? nextCheckAt(cycle, stored, start, start + retry) : start + retry;
				if (stored === null || at === null) return discard();
			} else if (at === start && after != null && (job?.next_read_at ?? 0) <= after)
				// A dispatched read must advance the due time before another can follow.
				return discard();
			wake(start, Math.min(at, start + maxTimerMs), retry);
		}
		function wake(start: number, at: number, retry: number) {
			if (!validTime(at)) return discard();
			entry.start = start;
			entry.at = at;
			entry.cancel = timer(() => supervise(tick(start, at, retry).catch(discard)), at - start);
		}
		async function tick(start: number, at: number, retry: number) {
			if (!entry.cancel) return;
			if (!current()) return discard();
			const cancel = entry.cancel;
			entry.cancel = undefined;
			cancel();
			const time = now();
			if (!validTime(time) || time < start || (at > start && time === start)) return discard();
			// An early callback waits out the rest of its delay.
			if (time < at) return wake(time, at, retry);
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
				latest = validTime(value) && value >= latest ? value : Infinity;
				return value;
			}
			const run = async () => {
				const job = await load(id);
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
		// The caller has just read this job. Keep its cutoff in case the next lookup fails.
		start(job: ImageJob) {
			cycles.set(job.id, cycleSpan(job));
			return arm(job.id);
		},
		state(id: string, at: number): "checking" | number | null {
			if (!enabled() || !validTime(at)) return null;
			const entry = entries.get(id);
			if (entry?.start !== undefined && at < entry.start) return null;
			if (inFlight.has(`pair:${id}`) || (entry && !entry.cancel)) return "checking";
			return entry?.at ?? null;
		},
		close() {
			for (const id of entries.keys()) stop(id);
		},
	};
}
