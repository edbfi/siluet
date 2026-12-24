import { isDeepStrictEqual } from "node:util";
import { isFresh } from "../../../shared/providers/inventory";
import type { ImageJob } from "../../db/image-job-store";
import type { Installation, StudioDatabase } from "../../db/installation";
import { deliveryIdentity } from "../../db/job-delivery";
import { scheduledRetirement, seedanceCompletionWork } from "../../db/pair-completion";
import { validPairGeneration } from "../../db/pair-intent";
import type { RecoverySnapshot, reopenedPairs } from "../../db/pair-recovery";
import type { PairResult } from "../../db/pair-settlement";
import {
	claimedPairWork,
	type PairQueue,
	type PairSlot,
	type PairWriter,
	pendingSlot,
	seedanceCaptureWork,
} from "../../db/pair-staging";
import {
	type PairFile,
	StalePairOriginal,
	seedancePairOriginals,
} from "../../db/pair-verification";
import { seedancePairWriters } from "../../db/save-intent";
import { saveTryLimit } from "../../db/save-retry";
import type { TaskObservation } from "../../providers/image-job";
import { observedHappyWanPair, pairDestinations } from "../../providers/toapis/video/happywan-pair";
import { observedSeedancePair } from "../../providers/toapis/video/pair-result";
import { pairCaptures, seedancePairCaptures } from "../gallery/pair-capture";
import { seedanceCleanup } from "../gallery/pair-retirement";
import { inspectPairFile, seedancePairVerification } from "../gallery/pair-verification";
import { seedanceJointRemoval } from "../gallery/seedance-removal";
import type { scheduleReadTimer } from "./polling";
import { resultExpiresAt } from "./result-window";

type Source = { url: string; observedAt: number; expiresAt: number };
type Retry = Omit<PairSlot, "position" | "due">;
type Reopened = Awaited<ReturnType<typeof reopenedPairs>>[number] & { slot?: PairSlot };
type Pending = {
	cancel?: () => void;
	job: ImageJob;
	latest: number;
	observedAt: number;
	reserve: (position: 1 | 2, url: string) => boolean;
	/** Transfers that stopped without a settled result. Their rows may still wait. */
	lost: Map<1 | 2, Reopened>;
	urls: Map<
		1 | 2,
		{
			url: string;
			cutoff: number;
			due: number;
			active?: boolean;
			captured?: { revision: string; generation: number; cause: PairSlot["cause"] };
			retry?: Retry;
			oneShot?: boolean;
		}
	>;
};

// Direct tests only. Keep the primary and its retry callback inside this tracker.
// Clearing it is permanent.
export function seedancePairHandoffs(
	installation: Installation,
	fixtureEnabled: () => boolean,
	now: () => number,
	schedule: typeof scheduleReadTimer,
	wake: (id: string) => void,
) {
	let closed = false;
	const enabled = () => !closed && fixtureEnabled();
	const {
		ready,
		clear,
		committed,
		captureStart,
		capturedWindow,
		available,
		bind,
		dropCaptured,
		dropLost,
		reconcileCandidate,
		retryLink,
		discard,
	} = handoffs(enabled, now, schedule, wake, {
		installation,
		family: "seedance",
	});
	const records = seedancePairOriginals(installation, enabled);
	const writers = seedancePairWriters(installation, enabled, ready);
	const capture = seedancePairCaptures(installation, enabled, now, ready, captureStart);
	// Publication can release a charge before the capture returns its private source.
	const active = new Set<{ id: string }>();
	const removals = seedanceJointRemoval(installation, enabled, discard, (id) =>
		[...active].some((writer) => writer.id === id),
	);
	return {
		ready,
		dropLost,
		committed,
		async claimReplacement(
			request: PairSlot & { job: ImageJob },
			options: Omit<Parameters<typeof writers.claimPairStaged>[1], "priorUnchanged">,
		) {
			const { position, generation, cause, previousRevision } = request;
			const job = { ...request.job };
			if (!enabled() || !previousRevision) return;
			const prior = (await records.scan("prior")).find(
				(row) =>
					row.job_id === job.id &&
					row.position === position &&
					row.revision === previousRevision &&
					isDeepStrictEqual(row.identity, deliveryIdentity(job)),
			);
			const slot = prior && pendingSlot(prior.member);
			if (
				!prior ||
				prior.member.cleanup ||
				!slot ||
				slot.generation !== generation ||
				slot.cause !== cause ||
				slot.due !== request.due ||
				slot.tries !== request.tries ||
				slot.rank !== request.rank
			)
				return;
			const drop = retryLink(job, slot);
			if (!drop) return;
			const checked = await inspectPairFile(installation, records, prior).catch((error) => {
				// A competing claim can win between the scan and the inspection.
				if (enabled() && !(error instanceof StalePairOriginal)) throw error;
			});
			if (!checked) return;
			if (!checked.unchanged) {
				drop();
				return;
			}
			return writers.claimInspected(
				{ job, position, generation, cause, previousRevision },
				options,
				{ ...prior.member, file_identity: checked.fileIdentity },
				checked.unchanged,
			);
		},
		async capture(...args: Parameters<typeof capture>) {
			const writer = { id: args[0].job.id };
			active.add(writer);
			try {
				return await capture(...args);
			} finally {
				active.delete(writer);
			}
		},
		removePair: removals.jobs,
		removeGalleryPair: removals.gallery,
		retirements: () => seedanceCleanup(installation, enabled, dropCaptured),
		retryRetirements: () =>
			seedanceCleanup(installation, enabled, dropCaptured, {
				now,
				available,
				bind,
				capturedWindow,
			}),
		verification(slots: Parameters<typeof seedancePairVerification>[3]) {
			const { pending, finish } = seedancePairVerification(
				installation,
				fixtureEnabled,
				now,
				slots,
				{ available, bind },
			);
			return {
				pending,
				async finish(row: Parameters<typeof finish>[0], signal: AbortSignal) {
					const { job_id, position, revision } = row;
					if (!row.member.candidate) {
						await finish(row, signal);
						dropCaptured(job_id, position, revision);
						return;
					}
					try {
						await finish(row, signal);
					} finally {
						await reconcileCandidate(job_id, position, revision);
					}
				},
			};
		},
		clear() {
			closed = true;
			removals.clear();
			clear();
		},
	};
}

export function pairHandoffs(
	installation: Installation,
	fixtureEnabled: () => boolean,
	closed: () => boolean,
	now: () => number,
	readable: (job: ImageJob, connection: Pick<StudioDatabase, "get">) => Promise<boolean>,
	schedule: typeof scheduleReadTimer,
	wake?: (id: string) => void,
) {
	const {
		captureStart,
		dropCaptured: _,
		dropLost: _lost,
		capturedWindow: _window,
		reconcileCandidate: _reconcile,
		retryLink: _retry,
		...tracker
	} = handoffs(() => !closed() && fixtureEnabled(), now, schedule, wake, {
		installation,
		readable,
		family: "happywan",
	});
	// Closing aborts a transfer. Local cleanup can still record the outcome
	// while the fixture itself remains enabled.
	return {
		...tracker,
		available: async (...args: Parameters<typeof tracker.available>) => tracker.available(...args),
		capture: pairCaptures(installation, fixtureEnabled, now, readable, captureStart),
	};
}

// This cache lives only for the lifetime of one offline tracker. Never
// reconstruct a primary from a Jobs link or a later status Refresh.
function handoffs(
	enabled: () => boolean,
	now: () => number,
	schedule: typeof scheduleReadTimer,
	wake: ((id: string) => void) | undefined,
	access:
		| { installation: Installation; family: "seedance" }
		| {
				family: "happywan";
				installation: Installation;
				readable: (job: ImageJob, connection: Pick<StudioDatabase, "get">) => Promise<boolean>;
		  },
) {
	const claimed =
		access.family === "seedance" ? seedanceCaptureWork(access.installation) : claimedPairWork;
	const pending = new Map<string, Pending>();
	// Files without a link, from the startup snapshot or a transfer that lost its
	// link since. Each job gets one recovery read. A pending classification
	// or retirement cannot trigger a read until its damage retry commits.
	const eligible = new Map<string, number>();
	const unlinked = new Map<string, Map<1 | 2, Reopened>>();
	// A lost link shares that one read. Losing its replacement grants no other.
	const spent = new Set<string>();
	// A live completion can race startup. It already had its observation.
	let live = access.family === "seedance" ? undefined : new Set<string>();
	function resume(rows?: Awaited<ReturnType<typeof reopenedPairs>>) {
		const exclude = live;
		live = undefined;
		if (!exclude || !rows || !enabled()) return;
		for (const row of rows) {
			const id = row.job_id;
			if (exclude.has(id) || !validPairGeneration(row.generation, row.cause)) continue;
			const positions = unlinked.get(id) ?? new Map<1 | 2, Reopened>();
			positions.set(row.position, { ...row });
			unlinked.set(id, positions);
			if (row.revision === null) eligible.set(id, 0);
		}
	}
	function take(id: string, snapshot?: RecoverySnapshot) {
		// A later intent cannot inherit this read. A newly classified position
		// must also still own the exact rank committed for its damage retry.
		const positions = unlinked.get(id);
		unlinked.delete(id);
		const at = eligible.get(id) ?? 0;
		const accepted =
			eligible.delete(id) &&
			!!snapshot &&
			snapshot.every((member) => {
				const row = positions?.get(member.position);
				// Recovery settles a sibling that expired before the sweep reached it.
				if (!row) return member.due === null || (member.cutoff !== null && member.cutoff <= at);
				if (row.generation !== member.generation || row.cause !== member.cause) return false;
				return (
					member.due === null ||
					(row.revision === null && (!row.slot || isDeepStrictEqual(row.slot, pendingSlot(member))))
				);
			});
		// A refusal sends nothing. It also dropped both lists, so it cannot repeat.
		if (accepted) spent.add(id);
		return accepted;
	}
	function discard(id: string) {
		pending.get(id)?.cancel?.();
		pending.delete(id);
	}
	function clear() {
		for (const id of pending.keys()) discard(id);
		live = undefined;
		eligible.clear();
		unlinked.clear();
	}
	// Keep both destinations reserved for the observation while either
	// primary remains live. Only the next cutoff needs a timer.
	function arm(entry: Pending, sharedEnd = Infinity) {
		const id = entry.job.id;
		if (pending.get(id) !== entry) return;
		const sample = now();
		// An invalid clock proves no expiry. Keep both links and the last valid time.
		const time = Number.isSafeInteger(sample) ? sample : entry.latest;
		entry.latest = Math.max(entry.latest, time);
		let next = Infinity;
		for (const [position, source] of entry.urls) {
			source.cutoff = Math.min(source.cutoff, sharedEnd);
			if (!Number.isSafeInteger(source.cutoff) || source.cutoff <= entry.latest)
				entry.urls.delete(position);
			else next = Math.min(next, source.cutoff);
		}
		const delay = next - time;
		if (!Number.isSafeInteger(delay) || delay <= 0) {
			discard(id);
			// A reply cannot join a live entry, so wait until the sibling's link is gone.
			if (entry.lost.size && !spent.has(id)) {
				unlinked.set(id, entry.lost);
				eligible.set(id, entry.latest);
			}
			return;
		}
		entry.cancel?.();
		entry.cancel = schedule(async () => arm(entry), delay);
	}
	// Inspect the exact private capture without advancing the clock or consuming a link.
	function capturedWindow(
		job: ImageJob,
		position: 1 | 2,
		revision: string,
		generation: number,
		cause: PairSlot["cause"],
	) {
		const entry = pending.get(job.id);
		const source = entry?.urls.get(position);
		const captured = source?.captured;
		if (
			entry &&
			source &&
			captured?.revision === revision &&
			captured.generation === generation &&
			captured.cause === cause &&
			isDeepStrictEqual(deliveryIdentity(entry.job), deliveryIdentity(job))
		)
			return { latest: entry.latest, cutoff: source.cutoff };
	}
	function current(entry: Pending, position: 1 | 2, time: number) {
		if (!Number.isSafeInteger(time) || time < entry.latest || pending.get(entry.job.id) !== entry)
			return false;
		const source = entry.urls.get(position);
		if (!source) return false;
		entry.latest = time;
		if (time < source.cutoff) return enabled();
		arm(entry);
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
		return (queue: PairQueue, time: number, retained: ReadonlyMap<string, number>) => {
			if (!enabled() || !Number.isSafeInteger(time)) return;
			// Revisions from startup are only removed after the initial snapshot.
			for (const [id, positions] of unlinked) {
				for (const [position, row] of positions)
					if (row.revision !== null && retained.get(row.revision) !== row.generation)
						positions.delete(position);
				if (!positions.size) unlinked.delete(id);
			}
			const jobs = new Map(queue.map((item) => [item.job.id, item]));
			for (const { entry, position, source } of existing) {
				if (entry.urls.get(position) !== source || source.active || !current(entry, position, time))
					continue;
				const work = jobs.get(entry.job.id);
				const member = work?.positions.find((m) => m.position === position);
				if (
					source.captured
						? retained.get(source.captured.revision) === source.captured.generation
						: work && member && ready(work.job, member, time)
				)
					continue;
				entry.urls.delete(position);
				arm(entry);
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
			source.captured ||
			!current(entry, member.position, time) ||
			!isDeepStrictEqual(deliveryIdentity(entry.job), deliveryIdentity(job))
		)
			return false;
		return matchesSlot(source, member, worker);
	}
	function matchesSlot(
		source: { due: number; retry?: Retry; oneShot?: boolean },
		member: PairSlot,
		worker = true,
	) {
		const retry = source.retry;
		return (
			source.due === member.due &&
			(!retry
				? member.generation === 1 && member.cause === "completion" && !member.previousRevision
				: (worker || source.oneShot === true) &&
					retry.previousRevision === member.previousRevision &&
					retry.tries === member.tries &&
					retry.rank === member.rank &&
					retry.generation === member.generation &&
					retry.cause === member.cause)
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
			finish: (result?: PairResult, revision?: string, floor?: number) => void,
		) => void,
		worker = true,
	) {
		const { installation } = access;
		const { job, position } = claim;
		const snapshot = { ...claim };
		const id = job.id;
		const entry = pending.get(id);
		const cached = entry?.urls.get(position);
		if (!entry || !cached || !enabled() || !ready(job, snapshot, now(), worker)) return;
		const writer = await installation.use(async (db) => {
			const time = now();
			if (!current(entry, position, time)) return;
			const work = await db.transaction((tx) => claimed(tx, { ...snapshot, job: entry.job }, time));
			// A failed check can also outlast the cached address.
			const allowed =
				work && (access.family === "seedance" || (await access.readable(entry.job, db)));
			if (work) {
				for (const member of work.members) {
					const source = entry.urls.get(member.position);
					if (source && member.cutoff !== null)
						source.cutoff = Math.min(source.cutoff, member.cutoff);
				}
				arm(entry, resultExpiresAt(work.job) ?? 0);
			}
			const end = now();
			if (
				!ready(job, snapshot, end, worker) ||
				!work ||
				!allowed ||
				entry.urls.get(position) !== cached ||
				!isFresh(work.checkedAt, end)
			)
				return;
			// A one-shot tracker handoff cannot consume the worker's retry.
			// A stopped worker may retain its private source only after commit.
			cached.active = true;
			const finish = (result?: PairResult, revision?: string, floor = end) => {
				// Nothing for this job may run before the transfer's last allowed time.
				entry.latest = Math.max(entry.latest, floor);
				const reading = eligible.get(id);
				if (reading !== undefined) eligible.set(id, Math.max(reading, floor));
				if (entry.urls.get(position) !== cached) return;
				if (
					revision &&
					snapshot.tries + 1 < saveTryLimit &&
					current(entry, position, entry.latest)
				) {
					entry.urls.set(position, {
						url: cached.url,
						cutoff: cached.cutoff,
						due: cached.due,
						captured: { revision, generation: snapshot.generation, cause: snapshot.cause },
					});
					return;
				}
				// A scan earlier than the settlement cannot see its row, and would drop the link.
				if (
					result?.kind === "deferred" &&
					current(entry, position, Math.max(entry.latest, now(), result.settledAt))
				) {
					entry.urls.set(position, {
						url: cached.url,
						cutoff: cached.cutoff,
						due: result.due,
						retry: {
							previousRevision: snapshot.previousRevision,
							rank: snapshot.rank,
							generation: snapshot.generation,
							cause: snapshot.cause,
							tries: result.tries,
						},
					});
					return;
				}
				if (access.family === "happywan" && worker && !revision && result?.kind !== "held") {
					const { generation, cause } = snapshot;
					entry.lost.set(position, { job_id: id, position, generation, cause, revision: null });
				}
				entry.urls.delete(position);
				arm(entry);
			};
			if (!worker) finish();
			return {
				started: begin(
					{ url: cached.url, observedAt: entry.observedAt, expiresAt: cached.cutoff },
					(url) => entry.reserve(position, url),
					end,
					finish,
				),
			};
		});
		await writer?.started;
	}
	return {
		reopened: eligible,
		resume,
		take,
		// Only after a local loss commits. A replacement can already own this position.
		dropLost(row: PairFile) {
			const entry = pending.get(row.job_id);
			const source = entry?.urls.get(row.position);
			if (
				!entry ||
				!source ||
				source.active ||
				!isDeepStrictEqual(row.identity, deliveryIdentity(entry.job))
			)
				return;
			if (source.captured) {
				if (
					source.captured.revision !== row.revision ||
					source.captured.generation !== row.member.generation ||
					source.captured.cause !== row.member.cause
				)
					return;
			} else {
				const slot = pendingSlot(row.member);
				if (!source.retry || !slot || !matchesSlot(source, slot)) return;
			}
			entry.urls.delete(row.position);
			arm(entry);
		},
		// Local inspection must not advance the transfer clock or spend another rank's link.
		retryLink(job: ImageJob, slot: PairSlot) {
			const entry = pending.get(job.id);
			const source = entry?.urls.get(slot.position);
			if (!entry || !source?.retry || !ready(job, slot, entry.latest)) return;
			return () => {
				if (
					pending.get(job.id) !== entry ||
					entry.urls.get(slot.position) !== source ||
					source.active
				)
					return;
				entry.urls.delete(slot.position);
				arm(entry);
			};
		},
		// A second verifier can lose the race or the first one's reply can be lost.
		// Only a committed decision can release this exact non-runnable source.
		async reconcileCandidate(id: string, position: 1 | 2, revision: string) {
			const entry = pending.get(id);
			const source = entry?.urls.get(position);
			if (!entry || source?.captured?.revision !== revision) return;
			const work = await access.installation
				.use((db) =>
					db.transaction((tx) => seedanceCompletionWork(tx, id, Number.MAX_SAFE_INTEGER, "settle")),
				)
				.catch(() => undefined);
			const member = work?.members.find((m) => m.position === position);
			if (
				!work ||
				!member ||
				pending.get(id) !== entry ||
				entry.urls.get(position) !== source ||
				!member.retirement ||
				(member.retirement.kind === "promoted" ? member.original : member.retirement.revision) !==
					revision
			)
				return;
			const shared = resultExpiresAt(work.job) ?? 0;
			const retirement = member.retirement;
			const cutoff = Math.min(source.cutoff, member.cutoff ?? 0);
			// A rollback of the local clock must not discard an otherwise valid delay.
			if (
				retirement.kind === "rejected" &&
				retirement.classifiedAt !== undefined &&
				retirement.retryDue !== undefined &&
				scheduledRetirement(work.job, member, retirement.classifiedAt) &&
				retirement.retryDue < cutoff
			) {
				source.cutoff = cutoff;
				entry.latest = Math.max(entry.latest, retirement.classifiedAt);
			} else entry.urls.delete(position);
			arm(entry, shared);
		},
		dropCaptured(id: string, position: 1 | 2, revision: string) {
			const entry = pending.get(id);
			// A successful retry already rebound this position to the committed rank.
			if (entry?.urls.get(position)?.captured?.revision !== revision) return;
			entry.urls.delete(position);
			arm(entry);
		},
		capturedWindow,
		available(
			job: ImageJob,
			position: 1 | 2,
			revision: string,
			time: number,
			generation: number,
			cause: PairSlot["cause"],
			due?: number,
		) {
			if (!enabled()) return false;
			// Recovery reserves and consumes this snapshot in one installation.use.
			// A Refresh or a crashed reader's token cannot spend it.
			const row = unlinked.get(job.id)?.get(position);
			if (row?.revision === revision && row.generation === generation && row.cause === cause)
				return time >= (eligible.get(job.id) ?? 0);
			const entry = pending.get(job.id);
			const capture = capturedWindow(job, position, revision, generation, cause);
			if (!entry || !capture) return false;
			if (access.family === "seedance" && (due === undefined || due >= capture.cutoff))
				return false;
			return current(entry, position, time);
		},
		bind(
			id: string,
			revision: string,
			slot: PairSlot,
			floor: number,
			deadline?: { member: number; shared: number },
		) {
			const entry = pending.get(id);
			const row = unlinked.get(id)?.get(slot.position);
			if (
				enabled() &&
				row?.revision === revision &&
				row.generation === slot.generation &&
				row.cause === slot.cause
			) {
				row.revision = null;
				row.slot = slot;
				eligible.set(id, Math.max(eligible.get(id) ?? 0, floor));
				return;
			}
			const source = entry?.urls.get(slot.position);
			// Use the last authorized sample. A clock rollback after commit
			// must delay the writer without dropping its only source.
			if (
				enabled() &&
				entry &&
				source?.captured?.revision === revision &&
				source.captured.generation === slot.generation &&
				source.captured.cause === slot.cause
			) {
				entry.latest = Math.max(entry.latest, floor);
				entry.urls.set(slot.position, {
					url: source.url,
					cutoff: Math.min(source.cutoff, deadline?.member ?? Infinity),
					due: slot.due,
					retry: slot,
				});
				if (deadline) arm(entry, deadline.shared);
			}
		},
		clear,
		enabled,
		cleanupSnapshot,
		clockFloor: (id: string) => pending.get(id)?.latest ?? 0,
		ready,
		discard(id: string) {
			discard(id);
			take(id);
		},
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
			completion?: {
				armed: { position: 1 | 2; due: number; retry?: Retry; cutoff?: number }[] | undefined;
			};
			observedAt: number;
			reply: TaskObservation;
			latest: number;
		}) {
			// Check the exact correlated observation before touching an existing
			// entry or waking a worker. It cannot fall back to a HappyWan task.
			const seedance =
				access.family === "seedance" && job.task_id && job.business_id !== null
					? observedSeedancePair(reply, {
							model: job.model,
							business: job.business_id,
							taskId: job.task_id,
						})
					: undefined;
			if (
				access.family === "seedance" &&
				(!seedance?.pair || !seedance.reserve || pending.has(job.id) || !completion?.armed?.length)
			)
				return;
			// Withdrawal can suppress publication after commit. This completion
			// still belongs to the running tracker, never to restart recovery.
			if (completion?.armed?.length) live?.add(job.id);
			if (!enabled()) return;
			const expiresAt = resultExpiresAt(job) ?? 0;
			const prior = pending.get(job.id);
			if (prior) {
				prior.latest = Math.max(prior.latest, latest);
				arm(prior, expiresAt);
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
			const candidates = seedance
				? seedance.pair
				: job.task_id && observedHappyWanPair(reply, job.task_id);
			const reserve = seedance
				? seedance.reserve
				: job.task_id && pairDestinations(reply, job.task_id);
			if (!reserve || !candidates || prior || latest >= expiresAt) return;
			const urls: Pending["urls"] = new Map();
			const observedEnd = reply.kind === "observed" ? (reply.expiresAt ?? Infinity) : Infinity;
			for (const { position, due, retry, cutoff } of armed) {
				const primary = candidates[position - 1];
				if (primary.state === "available")
					urls.set(position, {
						url: primary.url,
						cutoff: Math.min(expiresAt, observedEnd, cutoff ?? Infinity),
						due,
						retry,
						oneShot: !retry?.previousRevision,
					});
			}
			if (!urls.size) return;
			const entry: Pending = {
				reserve,
				job,
				observedAt,
				latest,
				lost: new Map(),
				urls,
			};
			pending.set(job.id, entry);
			arm(entry);
		},
		start: (claim: PairWriter, begin: (source: Source) => unknown) =>
			start(claim, (source) => begin(source), false),
		captureStart: start,
	};
}
