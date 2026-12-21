import { isDeepStrictEqual } from "node:util";
import { isFresh } from "../../../shared/providers/inventory";
import type { ImageJob } from "../../db/image-job-store";
import type { Installation, StudioDatabase } from "../../db/installation";
import { deliveryIdentity } from "../../db/job-delivery";
import type { PairResult } from "../../db/pair-settlement";
import {
	claimedPairWork,
	type PairQueue,
	type PairSlot,
	type PairWriter,
} from "../../db/pair-staging";
import type { TaskObservation } from "../../providers/image-job";
import { observedHappyWanPair, pairDestinations } from "../../providers/toapis/video/happywan-pair";
import { pairCaptures } from "../gallery/pair-capture";
import type { scheduleReadTimer } from "./polling";
import { resultExpiresAt } from "./result-window";

type Source = { url: string; observedAt: number; expiresAt: number };
type Retry = Pick<PairWriter, "tries" | "rank" | "generation" | "previousRevision">;
type Pending = {
	cancel?: () => void;
	job: ImageJob;
	latest: number;
	observedAt: number;
	expiresAt: number;
	reserve: (position: 1 | 2, url: string) => boolean;
	urls: Map<
		1 | 2,
		{
			url: string;
			due: number;
			active?: boolean;
			retry?: Retry;
			oneShot?: boolean;
		}
	>;
};

// This cache lives only for the lifetime of one offline tracker. Never
// reconstruct a primary from a Jobs link or a later status Refresh.
export function pairHandoffs(
	installation: Installation,
	fixtureEnabled: () => boolean,
	closed: () => boolean,
	now: () => number,
	readable: (job: ImageJob, connection: Pick<StudioDatabase, "get">) => Promise<boolean>,
	schedule: typeof scheduleReadTimer,
	wake?: (id: string) => void,
) {
	const enabled = () => !closed() && fixtureEnabled();
	const pending = new Map<string, Pending>();
	function discard(id: string) {
		pending.get(id)?.cancel?.();
		pending.delete(id);
	}
	function clear() {
		for (const id of pending.keys()) discard(id);
	}
	function arm(entry: Pending, deadline = entry.expiresAt) {
		const id = entry.job.id;
		if (pending.get(id) !== entry || deadline > entry.expiresAt) return;
		entry.expiresAt = deadline;
		const delay = deadline - now();
		if (!Number.isSafeInteger(delay) || delay <= 0) return discard(id);
		entry.cancel?.();
		entry.cancel = schedule(async () => arm(entry), delay);
	}
	function current(entry: Pending, time: number) {
		if (!Number.isSafeInteger(time) || time < entry.latest || pending.get(entry.job.id) !== entry)
			return false;
		entry.latest = time;
		if (time < entry.expiresAt) return enabled();
		discard(entry.job.id);
		return false;
	}
	function notify(id: string) {
		if (wake)
			void Promise.resolve()
				.then(() => enabled() && wake(id))
				.catch(() => {});
	}
	// Snapshot references before the database scan. A new completion or
	// settlement during the scan must never be purged by older evidence.
	function cleanupSnapshot() {
		const existing = [...pending.values()].flatMap((entry) =>
			[...entry.urls].flatMap(([position, source]) =>
				source.active ? [] : [{ entry, position, source }],
			),
		);
		return (queue: PairQueue, time: number) => {
			if (!enabled() || !Number.isSafeInteger(time)) return;
			const jobs = new Map(queue.map((item) => [item.job.id, item]));
			for (const { entry, position, source } of existing) {
				if (entry.urls.get(position) !== source || source.active || !current(entry, time)) continue;
				const work = jobs.get(entry.job.id);
				const member = work?.positions.find((m) => m.position === position);
				if (work && member && ready(work.job, member, time)) continue;
				entry.urls.delete(position);
				if (!entry.urls.size) discard(entry.job.id);
			}
		};
	}
	function ready(job: ImageJob, member: PairSlot, time: number, worker = true) {
		const entry = pending.get(job.id);
		const source = entry?.urls.get(member.position);
		if (
			!entry ||
			!source ||
			source.active ||
			!current(entry, time) ||
			member.generation !== 1 ||
			!isDeepStrictEqual(deliveryIdentity(entry.job), deliveryIdentity(job))
		)
			return false;
		const retry = source.retry;
		return (
			source.due === member.due &&
			(!retry
				? !member.previousRevision
				: (worker || source.oneShot === true) &&
					retry.previousRevision === member.previousRevision &&
					retry.tries === member.tries &&
					retry.rank === member.rank &&
					retry.generation === member.generation)
		);
	}
	// Consume a primary once, immediately before starting its writer. Never
	// await a transfer while the installation connection is reserved.
	async function start(
		claim: PairWriter,
		begin: (
			source: Source,
			reserve: (url: string) => boolean,
			latest: number,
			finish: (result?: PairResult) => void,
		) => void,
		worker = true,
	) {
		const { job, position } = claim;
		const snapshot = { ...claim };
		const id = job.id;
		const entry = pending.get(id);
		const cached = entry?.urls.get(position);
		if (!entry || !cached || !enabled() || !ready(job, snapshot, now(), worker)) return;
		const writer = await installation.use(async (db) => {
			const time = now();
			if (!current(entry, time)) return;
			const work = await db.transaction((tx) =>
				claimedPairWork(tx, { ...snapshot, job: entry.job }, time),
			);
			// A failed check can also outlast the cached address.
			const allowed = work && (await readable(entry.job, db));
			if (work) arm(entry, resultExpiresAt(work.job) ?? 0);
			const cutoff = Math.min(
				entry.expiresAt,
				work?.members.find((m) => m.position === position)?.cutoff ?? Infinity,
			);
			const end = now();
			if (
				!ready(job, snapshot, end, worker) ||
				!work ||
				!allowed ||
				end >= cutoff ||
				entry.urls.get(position) !== cached ||
				!isFresh(work.checkedAt, end)
			)
				return;
			// A one-shot tracker handoff cannot consume the worker's retry.
			// A stopped worker may retain its private source only after commit.
			cached.active = true;
			const finish = (result?: PairResult) => {
				if (entry.urls.get(position) !== cached) return;
				if (result?.kind === "deferred" && current(entry, now())) {
					entry.urls.set(position, {
						url: cached.url,
						due: result.due,
						retry: {
							previousRevision: snapshot.previousRevision,
							rank: snapshot.rank,
							generation: snapshot.generation,
							tries: result.tries,
						},
					});
					return;
				}
				entry.urls.delete(position);
				if (!entry.urls.size && pending.get(id) === entry) discard(id);
			};
			if (!worker) finish();
			return {
				started: begin(
					{ url: cached.url, observedAt: entry.observedAt, expiresAt: cutoff },
					(url) => entry.reserve(position, url),
					end,
					finish,
				),
			};
		});
		await writer?.started;
	}
	return {
		clear,
		enabled,
		cleanupSnapshot,
		ready,
		discard,
		committed({
			row: job,
			previous,
			completion,
			observedAt,
			reply,
			latest,
		}: {
			row: ImageJob;
			previous: ImageJob;
			completion?: { armed: { position: 1 | 2; due: number; retry?: Retry }[] | undefined };
			observedAt: number;
			reply: TaskObservation;
			latest: number;
		}) {
			const expiresAt = resultExpiresAt(job) ?? 0;
			const prior = pending.get(job.id);
			if (prior) {
				if (expiresAt < prior.expiresAt) arm(prior, expiresAt);
				current(prior, latest);
			}
			if (!completion) return;
			const { armed } = completion;
			if (!armed) {
				// Transfers still need to enforce a shorter deadline once both URLs
				// have left the cache.
				if (expiresAt < (resultExpiresAt(previous) ?? 0)) notify(job.id);
				return;
			}
			if (!armed.length) return;
			notify(job.id);
			const candidates = job.task_id && observedHappyWanPair(reply, job.task_id);
			const reserve = job.task_id && pairDestinations(reply, job.task_id);
			if (!reserve || !candidates || prior || latest >= expiresAt) return;
			const urls: Pending["urls"] = new Map();
			for (const { position, due, retry } of armed) {
				const primary = candidates[position - 1];
				if (primary.state === "available")
					urls.set(position, { url: primary.url, due, retry, oneShot: !retry?.previousRevision });
			}
			if (!urls.size) return;
			const entry: Pending = {
				reserve,
				job,
				observedAt,
				expiresAt: Math.min(
					expiresAt,
					reply.kind === "observed" ? (reply.expiresAt ?? Infinity) : Infinity,
				),
				latest,
				urls,
			};
			pending.set(job.id, entry);
			arm(entry);
		},
		start: (claim: PairWriter, begin: (source: Source) => unknown) =>
			start(claim, (source) => begin(source), false),
		// Tracker close aborts the transfer. Local cleanup can still record its
		// outcome while the fixture itself remains enabled.
		capture: pairCaptures(installation, fixtureEnabled, now, readable, start),
	};
}
