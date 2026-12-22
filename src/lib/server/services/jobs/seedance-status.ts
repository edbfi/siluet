import { cycleSpan, type ImageJob } from "../../db/image-job-store";
import type { Installation, InstallationTransaction, StudioDatabase } from "../../db/installation";
import { resultLinkStore } from "../../db/job-result-links";
import {
	nextProviderStart,
	queryWindowEnd,
	recordProviderStart,
	recordQueryHold,
	retimeQueryStart,
} from "../../db/provider-gate";
import { currentSeedanceRead, recordSeedanceStatus } from "../../db/seedance-status";
import { nextCheckAt } from "../../db/status-cycle";
import { statusTimeoutMs, type TaskObservation } from "../../providers/image-job";
import { readPoyoStatus } from "../../providers/poyo/status";
import { matchesBillingOnly, observedResultLinks } from "../../providers/result-links";
import { statusUpdate } from "./observation";
import { readInterval } from "./polling";
import { pollCadence } from "./providers/cadence";
import type { queryHolds } from "./query-holds";
import { originalLinkLifetimeMs, poyoResultWindowMs, productionDelivery } from "./result-window";
import type { ProFixture } from "./seedance-submit";
import type { OriginalDelivery } from "./tracking";

const model = "seedance-1.0-pro";
const hold = statusTimeoutMs + pollCadence.poyo.initial + pollCadence.poyo.jitter;

function protect(db: StudioDatabase, until: number) {
	return db.transaction((tx) => recordQueryHold(tx, "poyo", until), { behavior: "immediate" });
}

function validExpiry(at: number | null) {
	return at === null || (Number.isSafeInteger(at) && at >= 0);
}

function firstResult(
	job: ImageJob,
	observation: Extract<TaskObservation, { kind: "observed" }>,
	distinct: (url: string) => boolean,
	observed: number,
) {
	if (
		!job.task_id ||
		job.submission_recorded_at === null ||
		!Number.isSafeInteger(job.submission_recorded_at + poyoResultWindowMs) ||
		!Number.isSafeInteger(observed + originalLinkLifetimeMs) ||
		!validExpiry(job.expires_at) ||
		!validExpiry(observation.expiresAt) ||
		observation.resultSet ||
		observation.positionedLayers ||
		observation.unsupportedLayers ||
		observation.unsupportedImageResult ||
		observation.multipleImageResult ||
		observation.unsupportedImageSet
	)
		return;
	// Private candidates are attached to the original adapter observation.
	// statusUpdate can suppress a valid address when the task has expired.
	const expected = { provider: job.provider, taskId: job.task_id, model };
	const links = observedResultLinks(observation, expected);
	const billingOnly = matchesBillingOnly(observation, expected);
	if (!links && !billingOnly) return;
	const available = links?.filter((link) => link.state === "available") ?? [];
	const gaps = links?.filter((link) => link.state !== "available") ?? [];
	const primary = available[0];
	const url = observation.resultUrl;
	if (
		url === null
			? available.length !== 0
			: billingOnly ||
				observation.unsupportedVideoResult ||
				gaps.length !== 0 ||
				available.length !== 1 ||
				primary?.position !== 1 ||
				primary.role !== "primary" ||
				primary.url !== url ||
				!distinct(url)
	)
		return;
	return { primary, gaps, unsupported: !!observation.unsupportedVideoResult };
}

/** `later` sent nothing, but may check again at that time. Nothing else restarts a refused job. */
export type TrialRead = "sent" | "refused" | { later: number };

// Only a stamped archive with the fixture transport starts this reader.
export async function readSeedanceTrial(
	{
		installation,
		fixture,
		closed,
		credential,
		now,
		random,
		holdQuery,
		deliver,
		completed: onCompleted,
	}: {
		installation: Installation;
		fixture: ProFixture;
		closed: () => boolean;
		credential: (
			job: ImageJob,
			tx: InstallationTransaction,
		) => Promise<{ key: string; revision: number; origin?: string } | null>;
		now: () => number;
		random: () => number;
		holdQuery: ReturnType<typeof queryHolds>;
		deliver?: (file: OriginalDelivery) => void;
		/** Its links are stored, so their expiry may be scheduled. */
		completed?: () => void;
	},
	input: ImageJob,
): Promise<TrialRead> {
	const job = Object.freeze({ ...input });
	const refused = new Error("Trial read refused");
	let pending:
		| {
				token: string;
				until: number;
				key: string;
				closesAt: number;
				sent: number;
				distinctOutput: (url: string) => boolean;
				reply: Promise<TaskObservation>;
		  }
		| undefined;
	let failure: { error: unknown } | undefined;
	function clock(floor: number) {
		try {
			const at = now();
			if (Number.isSafeInteger(at) && at >= floor) return at;
		} catch {}
		return null;
	}
	async function currentKey(tx: InstallationTransaction) {
		const active = await credential(job, tx);
		if (active?.key && active.origin === undefined && active.revision === job.revision)
			return active.key;
	}
	function live() {
		return !closed() && fixture.enabled();
	}
	let later: number | undefined;
	// Judge from the time that stopped this check. By now the job may already be due.
	function wait(from: number, earliest = 0) {
		const floor = Math.max(earliest, job.updated_at ?? 0);
		const next = nextCheckAt(cycleSpan(job), job.next_read_at, from, floor);
		later = next !== null && next > from ? next : undefined;
	}
	await installation.use(async (db) => {
		try {
			await db.transaction(
				async (tx) => {
					const start = clock(0);
					if (start === null || !live()) return;
					const current = await currentSeedanceRead(tx, job, start);
					if (!current) return wait(start);
					const active = await currentKey(tx);
					if (!active) return;
					const mark = clock(start);
					if (!live()) return;
					// The clock moved back or the span ended while the key was read.
					if (mark === null) return wait(start, start + pollCadence.poyo.initial);
					if (mark >= current.closesAt) return wait(mark, mark + pollCadence.poyo.initial);
					const opens = await nextProviderStart(tx, "poyo", "query", mark);
					if (opens > mark) {
						wait(mark, opens);
						// No check fits before the end. Store that, so the page and lists stop saying checking.
						if (later === undefined) await current.defer(opens);
						return;
					}
					const until = mark + hold;
					const reservation = await current.reserve(until);
					if (!reservation) return;
					const row = await recordProviderStart(tx, "poyo", "query", mark);
					let sent = mark;
					const request = fixture.request(
						(read) =>
							readPoyoStatus(
								read,
								active,
								current.task,
								"video",
								{
									kind: "seedance-pro-text-original",
									model,
									distinctOutput: current.distinctOutput,
								},
								model,
							),
						() => {
							const at = clock(mark);
							if (!live()) return false;
							if (at === null || at >= current.closesAt || until - at < statusTimeoutMs) {
								wait(mark, Math.max(at ?? mark, mark) + pollCadence.poyo.initial);
								return false;
							}
							sent = at;
							return true;
						},
					);
					if (!request) throw refused;
					pending = {
						...reservation,
						key: active,
						distinctOutput: current.distinctOutput,
						closesAt: current.closesAt,
						sent,
						reply: request.reply.catch(
							(): TaskObservation => ({ kind: "temporary", retryAfter: null }),
						),
					};
					if (sent > mark) await retimeQueryStart(tx, "poyo", row, sent);
				},
				{ behavior: "immediate" },
			);
		} catch (error) {
			if (!pending) {
				if (error !== refused) throw error;
				return;
			}
			// The read escaped the rolled-back transaction. Try to close the
			// query window before another caller gets this connection.
			failure = { error };
			await protect(db, queryWindowEnd(pending.sent)).catch(() => {});
		}
	});
	if (!pending) return later === undefined ? "refused" : { later };
	const observation = await pending.reply;
	const observed = clock(pending.sent);
	const holdAt = observed ?? pending.sent;
	const interval = readInterval(job, random);
	const until = holdQuery("poyo", observation, holdAt, interval);
	if (failure) {
		const deadline = Math.max(queryWindowEnd(pending.sent), until);
		// Surface the failure that lost the reservation, even if this hold fails too.
		await installation.use((db) => protect(db, deadline)).catch(() => {});
		throw failure.error;
	}
	if (until > holdAt) await installation.use((db) => recordQueryHold(db, "poyo", until));
	if (observed === null || !live()) return "sent";
	const read = pending;
	const completed = observation.kind === "observed" && observation.state === "completed";
	const candidate = completed
		? firstResult(job, observation, read.distinctOutput, observed)
		: undefined;
	if (completed && !candidate) return "sent";
	// Poyo.ai reports no expiry today. If a later reader does, it can shorten this deadline but never extend it.
	const capped =
		observation.kind === "observed" &&
		job.expires_at !== null &&
		observation.expiresAt !== null &&
		observation.expiresAt > job.expires_at
			? { ...observation, expiresAt: job.expires_at }
			: observation;
	const { update } = statusUpdate(job, capped, observed, interval, read.closesAt);
	// Latch faults even when the link writer catches a failed savepoint.
	let last: number | null = observed;
	function sample(): number | null {
		if (last === null || !live()) {
			last = null;
			return null;
		}
		last = clock(last);
		if (!live()) last = null;
		return last;
	}
	function tick() {
		const at = sample();
		if (at === null) throw refused;
		return at;
	}
	const first = candidate && {
		...candidate,
		tick,
		record: resultLinkStore(installation, () => sample() ?? Number.MAX_SAFE_INTEGER).record,
	};
	try {
		await installation.use(async (db) => {
			const saved = await db.transaction(
				async (tx) => {
					tick();
					const active = await currentKey(tx);
					if (!active || active !== read.key) return;
					tick();
					const row = await recordSeedanceStatus(tx, job, read, observed, update, first);
					if (row && !first) tick();
					return row;
				},
				{ behavior: "immediate" },
			);
			if (saved?.state === "completed") onCompleted?.();
			// Keep the post-commit handoff serialized with removal.
			if (saved?.save_due != null && first?.primary && deliver) {
				const at = sample();
				if (at === null) return;
				const delivery = productionDelivery(saved, first.primary.url, observed, at);
				if (delivery) deliver(delivery);
			}
		});
	} catch (error) {
		if (error !== refused) throw error;
	}
	return "sent";
}
