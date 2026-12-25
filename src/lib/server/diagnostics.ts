import type { Level, StoredEvent } from "../../../shared/diagnostics/event";
import { diagnosticCopies, eventCopy } from "../../db/diagnostic-copies";
import {
	type DiagnosticStore,
	type EventFilters,
	openDiagnosticStore,
	type StoreOps,
	storeLimits,
	type Wrap,
} from "../../db/diagnostic-store";
import type { Installation } from "../../db/installation";
import { type RecordInput, redactEvent } from "./redaction";
import { type ReportSelector, selectReport } from "./report";
import { type EventType, rateExempt } from "./types";

/** SPEC-diagnostics "Writes" and "Caps and retention". */
export const recorderLimits = {
	queue: 512,
	hardQueue: 1024,
	flushMs: 250,
	pauseMs: 60_000,
	agePruneMs: 60 * 60 * 1000,
	closeMs: 2000,
	burst: 100,
	perSecond: 20,
} as const;

// Of the 100-event burst, info leaves 40 tokens for warn and error, and warn leaves 20 for error.
const reserve: Record<Level, number> = { info: 40, warn: 20, error: 0 };

export type Clock = { now(): number };
export type DiagnosticsState = "available" | "paused" | "unavailable";
export type RecorderOptions = {
	/** Enables attribution through durable D2 assignments on reads only. */
	installation?: Pick<Installation, "use">;
	clock?: Clock;
	wrap?: Wrap;
	/** Fixed console lines; never a driver message or path. */
	log?: (line: string) => void;
	/** The flush timer; `null` leaves flushing to the caller, as tests do. */
	interval?: number | null;
	/** The whole shutdown's budget; tests shorten it. */
	closeMs?: number;
	runtime?: string;
};

export const consoleLines = {
	unavailable: "Diagnostics are unavailable for this run. See Settings › Diagnostics.",
	paused: "Diagnostics writes are paused. See Settings › Diagnostics.",
	resumed: "Diagnostics writes resumed.",
} as const;

type Queued = { event: StoredEvent; privileged: boolean };
export type LogCursor = { direction: "before" | "after"; generation: string; id: number };
const logPageSize = 50;

/**
 * Open the store and start the recorder. `record` is synchronous and never throws; the
 * studio never waits on, or fails because of, diagnostics.
 */
export async function createDiagnostics(dataDirectory: string, options: RecorderOptions = {}) {
	const diagnostics = startDiagnostics(dataDirectory, options);
	await diagnostics.ready;
	return diagnostics;
}

/**
 * Start the recorder at once and open the store in the background (SPEC-diagnostics,
 * "Startup"). Events recorded meanwhile wait in the queue, within its bounds, and flush once
 * the store is ready; a store that cannot open leaves diagnostics unavailable. `ready`
 * resolves either way and never rejects.
 */
export function startDiagnostics(dataDirectory: string, options: RecorderOptions = {}) {
	const closeMs = options.closeMs ?? recorderLimits.closeMs;
	const clock = options.clock ?? Date;
	const log = options.log ?? ((line: string) => console.error(line));
	const runtime = options.runtime ?? crypto.randomUUID();
	let state: DiagnosticsState = "available";
	let store: DiagnosticStore | null = null;
	let pausedUntil = 0;
	let nextAgePrune = 0;
	let epoch = 0;
	let flushing: Promise<void> | null = null;
	let timer: ReturnType<typeof setInterval> | undefined;
	const queue: Queued[] = [];
	const buckets = new Map<string, { tokens: number; at: number }>();
	const dropped = { info: 0, warn: 0, error: 0, rejected: 0, firstAtMs: 0, lastAtMs: 0 };
	const resetDropped = () =>
		Object.assign(dropped, { info: 0, warn: 0, error: 0, rejected: 0, firstAtMs: 0, lastAtMs: 0 });

	function note(count: number) {
		const now = clock.now();
		if (!dropped.firstAtMs) dropped.firstAtMs = now;
		dropped.lastAtMs = now;
		return count;
	}
	const drop = (level: Level) => {
		dropped[level] += note(1);
	};

	function unavailable() {
		if (state === "unavailable") return;
		state = "unavailable";
		queue.length = 0;
		clearInterval(timer);
		log(consoleLines.unavailable);
	}
	function pause() {
		pausedUntil = clock.now() + recorderLimits.pauseMs;
		if (state !== "available") return;
		state = "paused";
		log(consoleLines.paused);
	}

	function admitted(type: EventType, level: Level) {
		if (rateExempt(type)) return true;
		const now = clock.now();
		const bucket = buckets.get(type.category) ?? { tokens: recorderLimits.burst, at: now };
		bucket.tokens = Math.min(
			recorderLimits.burst,
			bucket.tokens + ((now - bucket.at) / 1000) * recorderLimits.perSecond,
		);
		bucket.at = now;
		buckets.set(type.category, bucket);
		if (bucket.tokens - 1 < reserve[level]) return false;
		bucket.tokens--;
		return true;
	}

	function enqueue(item: Queued, front = false) {
		const add = () => (front ? queue.unshift(item) : queue.push(item));
		if (queue.length < recorderLimits.queue) return void add();
		// Full: evict the oldest info, then, for a warn or higher, the oldest warn.
		let victim = queue.findIndex((queued) => queued.event.level === "info" && !queued.privileged);
		if (victim < 0 && item.event.level !== "info")
			victim = queue.findIndex((queued) => queued.event.level === "warn" && !queued.privileged);
		if (victim >= 0) {
			drop(queue[victim].event.level);
			queue.splice(victim, 1);
			return void add();
		}
		// Only error and diagnostics.* events take the queue past 512, up to 1,024.
		if (item.privileged && queue.length < recorderLimits.hardQueue) return void add();
		discard(item);
	}

	/** Count a dropped event; a dropped `diagnostics.dropped` gives its counts back instead. */
	function discard(item: Queued) {
		if (item.event.type !== "diagnostics.dropped") return drop(item.event.level);
		const { detail } = item.event;
		for (const key of ["info", "warn", "error", "rejected"] as const)
			dropped[key] += Number(detail[key] ?? 0);
		const first = Number(detail.firstAtMs ?? 0);
		if (first && (!dropped.firstAtMs || first < dropped.firstAtMs)) dropped.firstAtMs = first;
		dropped.lastAtMs = Math.max(dropped.lastAtMs, Number(detail.lastAtMs ?? 0));
	}

	function build(input: RecordInput) {
		const result = redactEvent(input, { runtime, now: clock.now(), dataDirectory });
		if (result.rejected) dropped.rejected += note(result.rejected);
		if (!result.event || !result.type) return null;
		return {
			type: result.type,
			queued: {
				event: result.event,
				privileged: result.event.level === "error" || result.type.category === "diagnostics",
			},
		};
	}

	function record(input: RecordInput) {
		try {
			if (state === "unavailable") return;
			const built = build(input);
			if (!built) return;
			if (!admitted(built.type, built.queued.event.level)) return drop(built.queued.event.level);
			enqueue(built.queued);
		} catch {
			// Diagnostics never fail the caller.
		}
	}

	/** Queue `diagnostics.dropped` with the counts since the last one. */
	function reportDropped() {
		if (!dropped.info && !dropped.warn && !dropped.error && !dropped.rejected) return;
		const detail = { ...dropped };
		resetDropped();
		const built = build({ type: "diagnostics.dropped", detail });
		if (built) enqueue(built.queued, true);
	}

	/** After a failed write: keep the batch's errors within the hard bound, drop the rest. */
	function account(batch: readonly Queued[]) {
		const kept: Queued[] = [];
		for (const item of batch) {
			if (item.event.level === "error" && queue.length + kept.length < recorderLimits.hardQueue)
				kept.push(item);
			else discard(item);
		}
		queue.unshift(...kept);
	}

	async function settle(ops: StoreOps) {
		const complete = await ops.checkpoint().catch(() => false);
		const room =
			(await ops.size()) + 2 * Math.max(storeLimits.growth.insert, storeLimits.growth.prune) <=
			storeLimits.total;
		return complete && room;
	}

	/** Prune batches until `done`; false when a batch fails or leaves the files unsettled. */
	async function pruneWhile(ops: StoreOps, more: () => Promise<boolean>, before?: number) {
		while (await more()) {
			const outcome = await ops.prune(before);
			if (outcome.failure || !outcome.settled) {
				pause();
				return false;
			}
			if (outcome.rows === 0) return true;
		}
		return true;
	}

	/**
	 * One flush, scheduled during `started`. A Clear since then discards the store it would
	 * write to, so the flush stops before it touches the store or takes events queued later.
	 */
	async function flushOnce(ops: StoreOps, started: number) {
		if (epoch !== started) return;
		const now = clock.now();
		if (state === "paused") {
			if (now < pausedUntil) return;
			if (!(await settle(ops))) return pause();
			state = "available";
			log(consoleLines.resumed);
		}
		if (epoch !== started) return;
		if (now >= nextAgePrune) {
			// Events older than 30 days go at startup and hourly, in the same batches. A prune
			// that fails is retried at the next flush after the pause.
			if (!(await pruneWhile(ops, async () => true, now - storeLimits.retentionMs))) return;
			nextAgePrune = now + recorderLimits.agePruneMs;
		}
		if (epoch !== started) return;
		// With nothing else to write, a flush can still record what was dropped.
		if (queue.length === 0) reportDropped();
		const batch = queue.splice(0, storeLimits.insertBatch);
		if (batch.length === 0) return;
		const events = batch.map((item) => item.event);
		let outcome = await ops.insert(events);
		if (outcome.failure === "full") {
			// The probe shows deletes succeed at the page cap: checkpoint, prune once, retry.
			// A blocked checkpoint or a failed or unsettled prune takes the same pause and accounting.
			const pruned = (await ops.checkpoint().catch(() => false)) ? await ops.prune() : null;
			outcome =
				pruned && !pruned.failure && pruned.settled
					? await ops.insert(events)
					: { committed: false, failure: "failed", settled: false, rows: 0 };
		}
		if (outcome.failure === "budget") {
			// Records may have refilled the queue meanwhile; the queue's own bounds apply.
			if (epoch === started) for (const item of batch.toReversed()) enqueue(item, true);
			return pause();
		}
		if (outcome.failure) {
			if (epoch === started) account(batch);
			return pause();
		}
		if (epoch === started) reportDropped();
		if (!outcome.settled) return pause();
		if ((await ops.used()) > storeLimits.pruneAbove)
			await pruneWhile(ops, async () => (await ops.used()) > storeLimits.pruneTo);
	}

	/** Write one batch, as the 250 ms timer does. */
	function flush(): Promise<void> {
		if (!store || state === "unavailable") return Promise.resolve();
		const current = store;
		const started = epoch;
		flushing ??= current
			.use((ops) => flushOnce(ops, started))
			.catch(() => pause())
			.finally(() => {
				flushing = null;
			});
		return flushing;
	}

	let closed = false;
	// Set when a close stopped waiting for the open.
	let abandoned = false;
	async function open() {
		const opened = await openDiagnosticStore(
			dataDirectory,
			options.wrap ? { wrap: options.wrap } : {},
		).catch(() => ({ store: null }) as const);
		// A close that stopped waiting for the open releases the store at once.
		if (abandoned) return void (await opened.store?.close().catch(() => {}));
		if (!opened.store) return unavailable();
		store = opened.store;
		// An incomplete startup checkpoint pauses writes before any write transaction, as
		// the age prune below would be.
		if (!opened.checkpointed) pause();
		if (opened.reset) record({ type: "diagnostics.reset", detail: { reason: opened.reset } });
		// Delete events older than 30 days at startup, then write what was queued meanwhile.
		await flush();
		if (options.interval !== null && !closed)
			timer = setInterval(() => void flush(), options.interval ?? recorderLimits.flushMs);
		timer?.unref?.();
	}
	const ready = open().catch(() => unavailable());

	return {
		runtime,
		/** Resolves once the store opened or diagnostics became unavailable; never rejects. */
		ready,
		record,
		flush,
		state: () => state,
		/** Clear is disabled until the store opens and while diagnostics are unavailable. */
		canClear: () => store !== null && state !== "unavailable",
		get generation() {
			return store?.generation ?? null;
		},
		/** Discard queued events and the store, then record `diagnostics.cleared`. */
		async clear() {
			if (closed || !store || state === "unavailable") return false;
			epoch++;
			// What was queued or dropped before Clear never reaches the new store.
			queue.length = 0;
			resetDropped();
			// A close or another Clear that ran first leaves the store closed; that never throws.
			if (!(await store.clear().catch(() => false))) {
				if (store) unavailable();
				return false;
			}
			if (state === "paused") {
				state = "available";
				log(consoleLines.resumed);
			}
			const built = build({ type: "diagnostics.cleared" });
			if (built) enqueue(built.queued, true);
			return true;
		},
		/** Read one page, newest first. */
		page(options?: { before?: number; limit?: number }) {
			if (!store || state === "unavailable") return Promise.resolve([]);
			return store.use((ops) => ops.page(options));
		},
		/** A generation and both page edges must come from the same turn of the store queue. */
		async logPage(filters: EventFilters, cursor?: LogCursor, report?: ReportSelector) {
			const current = store;
			if (!current || state === "unavailable") return null;
			const { installation } = options;
			const copies = await diagnosticCopies(installation, filters.job ? [filters.job] : []);
			const { sources, selection, ...page } = await current.use(async (ops) => {
				const { generation } = current;
				const cleared = cursor !== undefined && cursor.generation !== generation;
				const edge = cleared ? undefined : cursor;
				const slice = await ops.page({
					...filters,
					copies,
					...(edge && { [edge.direction]: edge.id }),
					limit: logPageSize + 1,
				});
				const more = slice.length > logPageSize;
				const events = slice.slice(0, logPageSize);
				if (edge?.direction === "after") events.reverse();

				const first = events[0]?.id;
				const last = events.at(-1)?.id;
				const older =
					last !== undefined &&
					(edge?.direction === "after"
						? (await ops.page({ ...filters, copies, before: last, limit: 1 })).length > 0
						: more);
				const newer =
					first !== undefined &&
					(edge?.direction === "after"
						? more
						: edge !== undefined &&
							(await ops.page({ ...filters, copies, after: first, limit: 1 })).length > 0);
				// Without a job filter, resolve just this page and any explicit
				// anchor outside it. Never hold the write queue on a studio read.
				const sources = new Set<string>();
				if (installation && !filters.job) {
					for (const event of events)
						if (event.detail.copy != null && event.ids.job) sources.add(event.ids.job);
					if (
						report &&
						report !== "latest" &&
						report.generation === generation &&
						!events.some((e) => e.id === report.id)
					) {
						const anchor = await ops.event(report.id);
						if (anchor?.detail.copy != null && anchor.ids.job) sources.add(anchor.ids.job);
					}
				}
				const ids = events.map((e) => e.id);
				const select = async (reader: StoreOps, assignments: typeof copies) => ({
					reportIds: Object.fromEntries(
						(await reader.reportableIds(assignments, ids)).map((id) => [id, `${generation}.${id}`]),
					),
					report: report
						? await selectReport(reader, assignments, generation, filters.job, report, clock)
						: null,
				});
				return {
					events,
					older: older ? `${generation}.${last}` : null,
					newer: newer ? `${generation}.${first}` : null,
					cleared,
					sources,
					selection: sources.size ? { generation, select } : await select(ops, copies),
				};
			});
			if (!("select" in selection)) return { ...page, ...selection };
			const visible = await diagnosticCopies(installation, [...sources]);
			return current.use(async (ops) => {
				if (current.generation !== selection.generation)
					return {
						events: [],
						older: null,
						newer: null,
						reportIds: {},
						report: null,
						cleared: true,
					};
				return { ...page, ...(await selection.select(ops, visible)) };
			});
		},
		async jobsWithReports(jobs: string[]) {
			const current = store;
			if (!current || state === "unavailable" || !jobs.length) return [];
			const started = epoch;
			const candidates = new Set(jobs);
			const copies = await diagnosticCopies(options.installation, [...candidates]);
			return current.use(async (ops) => {
				if (epoch !== started) return [];
				const pending = new Set(
					queue.filter(({ event }) => {
						if (event.level === "info" || !event.provider || !event.ids.job) return false;
						if (event.detail.copy == null)
							return (
								candidates.has(event.ids.job) &&
								!(event.type === "upload.failed" && event.detail.reason === "cancelled")
							);
						const group = eventCopy(copies, event);
						return group && group.assignment.outcome !== "cancelled";
					}),
				);
				// Write the matching events already queued when this read got its turn.
				// A prepended drop notice can take one slot in each batch.
				for (
					let remaining = queue.length;
					remaining > 0 &&
					state === "available" &&
					epoch === started &&
					queue.some((item) => pending.has(item));
					remaining -= storeLimits.insertBatch - 1
				)
					await flushOnce(ops, started).catch(() => pause());
				if (epoch !== started) return [];
				const eligible = await ops.reportableJobs(copies, jobs);
				return epoch === started ? jobs.filter((job) => eligible.has(job)) : [];
			});
		},
		/**
		 * Shut down within 2 s in all: wait for the open, flush, then close the database. When
		 * the time runs out, close resolves and the store's close, queued behind its current
		 * work, finishes in the background. A store that opens later closes at once.
		 */
		async close() {
			closed = true;
			clearInterval(timer);
			const deadline = performance.now() + closeMs;
			const opened = await within(ready, deadline);
			if (!opened) abandoned = true;
			while (
				opened &&
				store &&
				queue.length > 0 &&
				state === "available" &&
				performance.now() < deadline
			)
				if (!(await within(flush(), deadline))) break;
			const current = store;
			store = null;
			if (current) await within(current.close(), deadline);
		},
	};
}
export type Diagnostics = ReturnType<typeof startDiagnostics>;

/** Whether `work` settled before `deadline`, a `performance.now()` time. */
async function within(work: Promise<unknown>, deadline: number) {
	let wait: ReturnType<typeof setTimeout> | undefined;
	const settled = await Promise.race([
		work.then(
			() => true,
			() => true,
		),
		new Promise<false>((resolve) => {
			wait = setTimeout(() => resolve(false), Math.max(0, deadline - performance.now()));
		}),
	]);
	clearTimeout(wait);
	return settled;
}
/** What a service is given to record events; it never throws. */
export type RecordEvent = (input: RecordInput) => void;
