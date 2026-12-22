import { isFresh } from "../../../shared/providers/inventory";
import type { ImageJob } from "../../db/image-job-store";
import type { Installation, InstallationTransaction, StudioDatabase } from "../../db/installation";
import { resultLinkStore } from "../../db/job-result-links";
import { sessionDeadline } from "../../db/owner-proofs";
import type { PairMember } from "../../db/pair-completion";
import { type RecoverySnapshot, recoverablePair } from "../../db/pair-recovery";
import {
	authorizePairAction,
	type PairAgainAction,
	type PairRetryAction,
} from "../../db/pair-retry-access";
import {
	cancelPairRead,
	currentPairRead,
	recordPairStatus,
	reservePairRead,
} from "../../db/pair-status";
import {
	nextProviderStart,
	recordProviderStart,
	recordQueryHold,
	retimeQueryStart,
} from "../../db/provider-gate";
import { isRuntimeInstallation } from "../../db/runtime-installation";
import { policy } from "../../db/security-state";
import { statusTimeoutMs } from "../../providers/image-job";
import { readOfflineHappyWanPair } from "../../providers/toapis/video";
import { currentPairFile } from "../gallery/pair-detail";
import { AccessError } from "../owner/access-error";
import { statusUpdate } from "./observation";
import type { pairHandoffs } from "./pair-handoff";
import { readInterval } from "./polling";
import { pollCadence } from "./providers/cadence";
import type { queryHolds } from "./query-holds";

export async function unchangedPairPrior(installation: Installation, member: PairMember) {
	const { original: revision, size, file_identity } = member;
	if (!revision || !size || !file_identity || !isRuntimeInstallation(installation)) return false;
	try {
		return await currentPairFile(installation, { revision, size, file_identity });
	} catch {
		return false;
	}
}

// Direct automatic tests, fixture Refresh, recovery and signed downloads.
// Keep the reservation through handoff, but release the database before
// waiting for a simulated response.
export async function refreshOfflinePair(
	installation: Installation,
	job: ImageJob,
	respond: (taskId: string) => Response | Promise<Response>,
	enabled: () => boolean,
	now: () => number,
	random: () => number,
	holdQuery: ReturnType<typeof queryHolds>,
	access: { since: number; readable: (db: Pick<StudioDatabase, "get">) => Promise<boolean> },
	committed?: ReturnType<typeof pairHandoffs>["committed"],
	purpose:
		| { kind: "manual" | "automatic" }
		| { kind: "recovery"; take: (snapshot: RecoverySnapshot) => boolean }
		| {
				kind: "action";
				action: PairRetryAction | PairAgainAction;
				discard: () => void;
				checked: () => void;
		  } = { kind: "manual" },
) {
	const recovery = purpose.kind === "recovery" ? purpose : undefined;
	const retry = purpose.kind === "action" ? purpose : undefined;
	const id = job.task_id;
	if (!id || !enabled()) return;
	const unchanged = (member: PairMember) => unchangedPairPrior(installation, member);
	const token = crypto.randomUUID();
	const cadence = pollCadence.toapis;
	const hold = statusTimeoutMs + cadence.initial + cadence.jitter;
	const request = await installation.use(async (db) => {
		const started = now();
		if (
			!Number.isSafeInteger(started) ||
			started < access.since ||
			job.submission_recorded_at === null ||
			started < job.submission_recorded_at
		)
			return;
		const reserved = await db.transaction(
			async (tx) => {
				if (retry) {
					const prior = await authorizePairAction(
						tx,
						retry.action,
						started,
						(_, db) => access.readable(db),
						undefined,
						unchanged,
					);
					if (
						!prior ||
						prior.job.pause_reason !== job.pause_reason ||
						prior.job.save_outcome !== job.save_outcome ||
						prior.job.next_read_at !== job.next_read_at
					)
						return;
				}
				return reservePairRead(
					tx,
					job,
					token,
					started,
					hold,
					enabled,
					purpose.kind === "action" ? "manual" : purpose.kind,
				);
			},
			{
				behavior: "immediate",
			},
		);
		if (!reserved) return;
		const { snapshot, closesAt } = reserved;
		retry?.discard();
		const reservation = { token, until: reserved.until, prior: job };
		const refused = new Error("Unsent pair read");
		return db
			.transaction(
				async (tx) => {
					const current = await currentPairRead(tx, job, token, started, reserved);
					const grant =
						retry &&
						(await authorizePairAction(
							tx,
							retry.action,
							started,
							(_, db) => access.readable(db),
							reservation,
							unchanged,
						));
					const readable = retry ? !!grant : await access.readable(tx);
					const allowed = (time: number, floor: number) =>
						current !== null &&
						readable &&
						enabled() &&
						Number.isSafeInteger(time) &&
						time >= floor &&
						time < reservation.until &&
						(closesAt === undefined || time < closesAt) &&
						(!grant || time < grant.end) &&
						isFresh(current, time) &&
						(!recovery || (!!snapshot && recoverablePair(job, snapshot, time)));
					if ((await nextProviderStart(tx, "toapis", "query", started)) > started) throw refused;
					const mark = now();
					if (!allowed(mark, started)) throw refused;
					const row = await recordProviderStart(tx, "toapis", "query", mark);

					const sent = now();
					if (!allowed(sent, mark) || (recovery && (!snapshot || !recovery.take(snapshot))))
						throw refused;
					const reply = readOfflineHappyWanPair(id, respond);
					// The immediate transaction keeps other readers out until the start
					// reflects the actual handoff. Never wait for the provider here.
					if (sent > mark) {
						try {
							await retimeQueryStart(tx, row, sent);
						} catch {
							// Keep the original start and process the reply, including any
							// provider hold, if the timestamp adjustment alone fails.
						}
					}
					return { sent, snapshot, reservation, reply, closesAt };
				},
				{ behavior: "immediate" },
			)
			.catch(async (error) => {
				if (error !== refused) throw error;
				// Roll back pruning with the tentative start, then release only our own token.
				await cancelPairRead(db, job, token, reservation.until);
			});
	});
	if (!request) return;
	const observation = await request.reply;
	const finished = now();
	const monotone = Number.isSafeInteger(finished) && finished >= request.sent;
	const observed = monotone ? finished : request.sent;
	const interval = readInterval(job, random);
	const until = holdQuery("toapis", observation, observed, interval);
	// The provider signal survives lost job authority and settlement rollback.
	if (until > observed) await installation.use((db) => recordQueryHold(db, "toapis", until));
	if (!monotone) return;
	const { update } = statusUpdate(job, observation, finished, interval, request.closesAt);
	// Link storage has a private savepoint. Withdrawal of the whole
	// fixture must also roll back status, both intents and their FIFO ranks.
	const withdrawn = new Error("Pair status withdrawn");
	let latest = finished;
	const current = () => {
		const time = now();
		if (!Number.isSafeInteger(time) || time < latest || !enabled()) latest = Infinity;
		else latest = time;
		return latest;
	};
	const links = resultLinkStore(installation, current, () => current() !== Infinity);
	try {
		return await installation.use(async (db) => {
			const result = await db.transaction(
				async (tx) => {
					const time = current();
					if (time === Infinity) return;
					const grant =
						retry &&
						(await authorizePairAction(tx, retry.action, time, (_, db) => access.readable(db), {
							...request.reservation,
							settling: true,
						}));
					let sessionEnd = grant?.end;
					if (retry && !grant) {
						if (time >= request.reservation.until) return;
						await policy(tx);
						sessionEnd = await sessionDeadline(tx, retry.action.digest, time);
						if (!Number.isSafeInteger(sessionEnd)) return;
					}
					const expired = new Error("Pair retry expired during admission");
					const record = async (target: InstallationTransaction, at: number) => {
						const recorded = await recordPairStatus(
							target,
							job,
							token,
							at,
							update,
							enabled,
							observation,
							finished,
							links.recordPair,
							request.snapshot && { snapshot: request.snapshot, sent: request.sent },
							grant ?? (retry ? { disputedUntil: request.reservation.until } : undefined),
							unchanged,
							request.closesAt === undefined ? undefined : request.reservation.until,
						);
						if (recorded && !(await access.readable(target))) throw withdrawn;
						const end = current();
						if (
							end === Infinity ||
							(recorded && !isFresh(recorded.checkedAt, end)) ||
							(sessionEnd !== undefined && (end >= request.reservation.until || end >= sessionEnd))
						)
							throw withdrawn;
						if (
							grant &&
							(end >= (recorded?.recheckAt ?? Infinity) ||
								recorded?.completion?.armed?.some(
									(a) => "cutoff" in a && typeof a.cutoff === "number" && end >= a.cutoff,
								))
						)
							throw expired;
						return recorded;
					};
					if (!grant) return record(tx, time);
					// Each position may cross a shorter deadline once, including a
					// missing sibling that would have been eligible for a later Retry.
					for (let pass = 0; ; pass++) {
						try {
							return await tx.transaction((nested) => record(nested, latest));
						} catch (error) {
							if (error !== expired) throw error;
							if (pass === 2) throw withdrawn;
						}
					}
				},
				{ behavior: "immediate" },
			);
			// Publish after commit and before a queued worker can inspect either rank.
			if (result && committed)
				committed({ ...result, previous: job, observedAt: finished, reply: observation, latest });
			if (result) retry?.checked();
			return result?.completion?.expiryChanged;
		});
	} catch (error) {
		if (error !== withdrawn && !(error instanceof AccessError)) throw error;
	}
}
