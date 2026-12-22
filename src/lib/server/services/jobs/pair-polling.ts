import type { ImageJob } from "../../db/image-job-store";
import type { Installation, StudioDatabase } from "../../db/installation";
import { automaticPairAt } from "../../db/pair-status";
import { maxTimerMs, type scheduleReadTimer } from "./polling";

type Entry = { cancel?: () => void; start?: number; at?: number };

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
	function arm(id: string, floor = now(), after?: number | null): Promise<void> {
		stop(id);
		if (!enabled() || !Number.isSafeInteger(floor)) return Promise.resolve();
		const entry: Entry = {};
		entries.set(id, entry);
		const current = () => entries.get(id) === entry && enabled();
		const discard = () => {
			if (entries.get(id) === entry) stop(id);
		};
		async function schedule() {
			const job = await get(id);
			if (!job || !current()) return discard();
			const checked = now();
			if (!Number.isSafeInteger(checked) || checked < floor) return discard();
			const due = await installation.use(async (db) => {
				const at = await automaticPairAt(db, job, checked);
				if (at !== null && current() && (await readable(job, db))) return at;
			});
			const start = now();
			if (due === undefined || !current() || !Number.isSafeInteger(start) || start < checked)
				return discard();
			const delay = Math.max(0, due - start);
			// Outside triggers may wake immediately. A tick needs either a real
			// delay or a newly advanced due time after a dispatched read.
			if (!delay && after !== undefined && (after === null || (job.next_read_at ?? 0) <= after))
				return discard();
			const wait = Math.min(maxTimerMs, delay);
			entry.start = start;
			entry.at = start + wait;
			entry.cancel = timer(() => supervise(tick(start, delay).catch(discard)), wait);
		}
		async function tick(start: number, delay: number) {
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
			if (current()) await arm(id, latest, sent ? time : null);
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
