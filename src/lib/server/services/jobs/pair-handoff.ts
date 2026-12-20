import { isDeepStrictEqual } from "node:util";
import { isFresh } from "../../../shared/providers/inventory";
import type { ImageJob } from "../../db/image-job-store";
import type { Installation, StudioDatabase } from "../../db/installation";
import { deliveryIdentity } from "../../db/job-delivery";
import { claimedPairWork, type PairWriter } from "../../db/pair-staging";
import type { TaskObservation } from "../../providers/image-job";
import { observedHappyWanPair, pairDestinations } from "../../providers/toapis/video/happywan-pair";
import { pairCaptures } from "../gallery/pair-capture";
import type { scheduleReadTimer } from "./polling";
import { resultExpiresAt } from "./result-window";

type Source = { url: string; observedAt: number; expiresAt: number };
type Pending = {
	cancel?: () => void;
	job: ImageJob;
	latest: number;
	observedAt: number;
	expiresAt: number;
	reserve: (position: 1 | 2, url: string) => boolean;
	urls: Map<1 | 2, { url: string; due: number }>;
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
	// Consume a primary once, immediately before starting its writer. Never
	// await a transfer while the installation connection is reserved.
	async function start(
		claim: PairWriter,
		begin: (source: Source, reserve: (url: string) => boolean, latest: number) => void,
	) {
		const { job, position } = claim;
		const snapshot = { ...claim };
		const id = job.id;
		const entry = pending.get(id);
		const cached = entry?.urls.get(position);
		if (
			!entry ||
			!enabled() ||
			!cached ||
			cached.due !== claim.due ||
			!isDeepStrictEqual(deliveryIdentity(entry.job), deliveryIdentity(job))
		)
			return;
		const writer = await installation.use(async (db) => {
			const time = now();
			if (!current(entry, time)) return;
			const work = await db.transaction((tx) =>
				claimedPairWork(tx, { ...snapshot, job: entry.job }, time),
			);
			// A failed check can also outlast the cached address.
			const allowed = work && (await readable(entry.job, db));
			if (work) arm(entry, resultExpiresAt(work.job) ?? 0);
			const url = entry.urls.get(position)?.url;
			const end = now();
			if (!current(entry, end) || !work || !allowed || !url || !isFresh(work.checkedAt, end))
				return;
			entry.urls.delete(position);
			if (!entry.urls.size) discard(id);
			return {
				started: begin(
					{ url, observedAt: entry.observedAt, expiresAt: entry.expiresAt },
					(url) => entry.reserve(position, url),
					end,
				),
			};
		});
		await writer?.started;
	}
	return {
		clear,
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
			completion?: { armed: { position: 1 | 2; due: number }[] | undefined };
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
			for (const { position, due } of armed) {
				const primary = candidates[position - 1];
				if (primary.state === "available") urls.set(position, { url: primary.url, due });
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
			start(claim, (source) => begin(source)),
		// Tracker close aborts the transfer. Local cleanup can still record its
		// outcome while the fixture itself remains enabled.
		capture: pairCaptures(installation, fixtureEnabled, now, readable, start),
	};
}
