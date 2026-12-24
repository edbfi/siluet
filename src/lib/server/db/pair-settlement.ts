import { isDeepStrictEqual } from "node:util";
import { sql } from "drizzle-orm";
import { resultExpiresAt } from "../services/jobs/result-window";
import type { Installation, InstallationTransaction } from "./installation";
import { deliveryIdentity } from "./job-delivery";
import { firstPairWork, scheduledRetirement, seedanceCompletionWork } from "./pair-completion";
import { narrowPairIntent } from "./pair-intent";
import type { PairWriter } from "./pair-staging";
import { isRuntimeInstallation, runtimeEntry } from "./runtime-installation";
import { saveBackoff, saveTryLimit } from "./save-retry";

export type PairResult =
	| { kind: "held" | "fenced" | "released" }
	| { kind: "deferred"; due: number; tries: number; settledAt: number };
type Settlement =
	| "expired"
	| "interrupted"
	| (Omit<PairWriter, "job" | "releaseWriter"> & {
			identity: ReturnType<typeof deliveryIdentity>;
			reason?: "destination" | "disk" | "close";
			cleanup: boolean;
	  });

// A failed transfer and a crash consume the same D9 try. A deadline
// sweep only retires waiters. It never takes a live writer's charge.
async function settle(
	readWork: typeof firstPairWork,
	tx: InstallationTransaction,
	id: string,
	now: number,
	action: Settlement,
): Promise<PairResult[]> {
	// Cancellation and disk holds need no new deadline. The clock can predate the claim.
	const stop = typeof action !== "string" && action.reason === "close";
	const disk = typeof action !== "string" && action.reason === "disk";
	const work = await readWork(tx, id, stop || disk ? Number.MAX_SAFE_INTEGER : now, "settle");
	if (!work) return [];
	const { job, members } = work;
	const end = resultExpiresAt(job);
	if (end === null || (end === 0 && job.expires_at !== 0)) return [];

	if (typeof action !== "string" && !isDeepStrictEqual(action.identity, deliveryIdentity(job)))
		return [];
	const results: PairResult[] = [];
	const cutoffs: Partial<Record<1 | 2, number>> = {};
	for (const member of members) {
		const {
			position,
			generation,
			cause,
			retirement,
			due,
			attempt,
			claimed_at,
			tries,
			rank,
			cleanup,
			original,
			cutoff,
		} = member;
		if (
			action === "expired" &&
			retirement &&
			(retirement.retryDue !== undefined || retirement.classifiedAt !== undefined)
		) {
			// A clock rollback delays a Seedance retry. It cannot expire one.
			const at =
				readWork === seedanceCompletionWork && Number.isSafeInteger(retirement.classifiedAt)
					? Math.max(now, retirement.classifiedAt ?? now)
					: now;
			if (scheduledRetirement(job, member, at)) continue;
			// Keep the displaced file and its charge bound until authenticated cleanup.
			if (
				!(await tx.get(sql`UPDATE gallery_pair_member SET details=json_remove(details,'$.retirement.retryDue','$.retirement.classifiedAt')
				WHERE job_id=${id} AND position=${position} AND generation=${generation} AND cause=${cause} AND details=${member.details} RETURNING position`))
			)
				throw Error("Pair retry expiry failed");
			results.push({ kind: "held" });
			continue;
		}
		const expired = now >= Math.min(cutoff ?? Infinity, end);
		if (action === "expired" && !expired) continue;
		if (due === null || (action === "expired" ? attempt !== null : attempt === null)) continue;
		if (
			typeof action !== "string" &&
			(action.position !== position ||
				action.generation !== generation ||
				action.cause !== cause ||
				action.token !== attempt ||
				action.claimedAt !== claimed_at ||
				action.rank !== rank ||
				action.previousRevision !== (original ?? undefined) ||
				action.tries !== tries ||
				action.due !== due)
		)
			continue;
		const reason = typeof action === "string" ? undefined : action.reason;
		const spent = tries + Number(attempt !== null && !stop && !disk);
		const held = expired || spent >= saveTryLimit || disk || reason === "destination";
		const next = held ? null : stop ? due : now + saveBackoff[tries];
		if (next !== null && !Number.isSafeInteger(next)) throw Error("Invalid pair retry time");
		const retryUntil = Math.min(cutoff ?? Infinity, end);
		if (original && retryUntil !== cutoff) cutoffs[position] = retryUntil;
		const details = original
			? JSON.stringify({
					retryUntil,
					...(!held || (typeof action !== "string" && action.cleanup) || cleanup
						? { previousRevision: original }
						: {}),
				})
			: held
				? JSON.stringify({
						retryUntil: cutoff ?? undefined,
						reason: disk ? "disk" : expired ? "expired" : (reason ?? "download"),
					})
				: cutoff === null
					? null
					: JSON.stringify({ retryUntil: cutoff });
		const updated =
			await tx.get(sql`UPDATE gallery_pair_member SET attempt=NULL,claimed_at=NULL,tries=${spent},due=${next},
			outcome=${original ? "damaged" : held ? "failed" : "pending"},hold=${held ? "failed" : null},details=${details}
			WHERE job_id=${id} AND position=${position} AND generation=${generation} AND cause=${cause} AND attempt IS ${attempt} AND due=${due}
			RETURNING position`);
		if (!updated) throw Error("Pair attempt was not settled");
		if (!cleanup && !(typeof action !== "string" && action.cleanup))
			await release(tx, id, position, rank, attempt, held);
		results.push(
			next === null
				? { kind: "held" }
				: stop
					? { kind: "released" }
					: { kind: "deferred", due: next, tries: spent, settledAt: now },
		);
	}
	if (Object.keys(cutoffs).length) await narrowPairIntent(tx, job, members, { cutoffs });
	return results;
}

async function release(
	tx: InstallationTransaction,
	id: string,
	position: number,
	rank: number | null,
	token: string | null,
	held: boolean,
) {
	const charge = sql`WHERE job_id=${id} AND media_position=${position} AND position=${rank} AND attempt IS ${token} RETURNING position`;
	if (
		!(await tx.get(
			held
				? sql`DELETE FROM gallery_staging ${charge}`
				: sql`UPDATE gallery_staging SET attempt=NULL,bytes=0 ${charge}`,
		))
	)
		throw Error("Pair attempt was not settled");
}

export function pairSettlement(installation: Installation, enabled: (() => boolean) | undefined) {
	return settlement(firstPairWork, installation, enabled);
}

// The offline trial can settle a known writer without scanning for work or recovering jobs.
export function seedanceSettlement(installation: Installation, enabled: () => boolean) {
	const { expirePairStaged, settlePairStaged, reconcilePairCleanup } = settlement(
		seedanceCompletionWork,
		installation,
		enabled,
	);
	return { expirePairStaged, settlePairStaged, reconcilePairCleanup };
}

function settlement(
	readWork: typeof firstPairWork,
	installation: Installation,
	enabled: (() => boolean) | undefined,
) {
	// Withdrawal stops new work, but an issued writer still owns its exact cleanup charge.
	async function write<T>(change: (tx: InstallationTransaction) => Promise<T>, cleanup = false) {
		if (!enabled || (!cleanup && !enabled())) return;
		const withdrawn = new Error("Pair settlement withdrawn");
		try {
			return await installation.use((db) =>
				db.transaction(
					async (tx) => {
						const count = await change(tx);
						if (!cleanup && !enabled()) throw withdrawn;
						return count;
					},
					{ behavior: "immediate" },
				),
			);
		} catch (error) {
			if (error !== withdrawn) throw error;
		}
	}
	return {
		async expirePairStaged(id: string, now: number) {
			return (await write((tx) => settle(readWork, tx, id, now, "expired")))?.length ?? 0;
		},
		// Commit the outcome even if file cleanup still owns the staging charge.
		async settlePairStaged(
			{
				job,
				position,
				token,
				claimedAt,
				generation,
				cause,
				rank,
				due,
				tries,
				previousRevision,
			}: PairWriter,
			clock: () => number,
			reason?: "destination" | "disk" | "close",
			cleanup = false,
		): Promise<PairResult> {
			if (!token) return { kind: "fenced" };
			const identity = deliveryIdentity(job);
			// A sibling can claim or defer while this writer waits for the connection.
			// Validate the pair and start backoff at the same transaction time.
			const results = await write(
				(tx) =>
					settle(readWork, tx, identity.id, clock(), {
						identity,
						generation,
						cause,
						previousRevision,
						position,
						token,
						claimedAt,
						rank,
						due,
						tries,
						reason,
						cleanup,
					}),
				cleanup,
			);
			return results?.[0] ?? { kind: "fenced" };
		},
		// Only HappyWan scans cleanup charges and recovers crashed writers.
		async pairCleanupCharges() {
			if (!enabled?.()) return [];
			return installation.use((db) =>
				db.transaction(async (tx) => {
					const jobs = await tx.all<{
						job_id: string;
					}>(sql`SELECT DISTINCT m.job_id FROM gallery_pair_member m JOIN gallery_staging s
					ON s.job_id=m.job_id AND s.media_position=m.position WHERE m.attempt IS NULL AND s.attempt IS NOT NULL`);
					const charges = [];
					for (const { job_id } of jobs) {
						const work = await firstPairWork(tx, job_id, Number.MAX_SAFE_INTEGER, "settle");
						if (!work) continue;
						for (const { position, generation, cause, cleanup, rank, original } of work.members)
							if (cleanup && rank !== null)
								charges.push({
									job: work.job,
									position,
									token: cleanup,
									rank,
									generation,
									cause,
									previousRevision: original ?? undefined,
								});
					}
					return enabled() ? charges : [];
				}),
			);
		},
		// A late shortage can hold the member while cleanup still owns the charge.
		async reconcilePairCleanup(
			{
				job,
				position,
				token,
				previousRevision,
				rank,
				generation,
				cause,
			}: Pick<
				PairWriter,
				"job" | "position" | "token" | "rank" | "generation" | "cause" | "previousRevision"
			>,
			state: "synced" | "shortage" = "synced",
		) {
			const identity = deliveryIdentity(job);
			return (
				(await write(async (tx) => {
					const work = await readWork(tx, identity.id, Number.MAX_SAFE_INTEGER, "settle");
					if (!token || !work || !isDeepStrictEqual(identity, deliveryIdentity(work.job)))
						return false;
					const member = work.members.find(
						(m) =>
							m.position === position &&
							m.generation === generation &&
							m.cause === cause &&
							m.cleanup === token &&
							m.rank === rank &&
							(m.original ?? undefined) === previousRevision,
					);
					if (!member) return false;
					if (state === "shortage" && member.due !== null) {
						const cutoff =
							member.cutoff === null
								? undefined
								: Math.min(member.cutoff, resultExpiresAt(work.job) ?? 0);
						const details = previousRevision
							? member.details
							: JSON.stringify({
									retryUntil: cutoff,
									reason: "disk",
								});
						if (
							!(await tx.get(sql`UPDATE gallery_pair_member SET due=NULL,outcome=${previousRevision ? "damaged" : "failed"},hold='failed',details=${details}
					WHERE job_id=${identity.id} AND position=${position} AND generation=${generation} AND cause=${cause} AND attempt IS NULL RETURNING position`))
						)
							throw Error("Pair shortage was not recorded");
						if (!previousRevision && cutoff !== undefined && cutoff !== member.cutoff)
							await narrowPairIntent(tx, work.job, work.members, {
								cutoffs: { [position]: cutoff },
							});
					}
					if (state === "synced") {
						await release(tx, identity.id, position, rank, token, member.due === null);
						// A stale replacement binding blocks unrelated Gallery cleanup.
						if (readWork === seedanceCompletionWork && previousRevision && member.due === null) {
							if (
								!(await tx.get(sql`UPDATE gallery_pair_member SET details=json_remove(details,'$.previousRevision')
								WHERE job_id=${identity.id} AND position=${position} AND generation=${generation} AND cause=${cause}
								AND attempt IS NULL AND due IS NULL AND details=${member.details} RETURNING position`))
							)
								throw Error("Pair cleanup binding was not released");
						}
					}
					return true;
				}, true)) ?? false
			);
		},
		// Settle crashed writers before inspecting paired originals or starting tracking.
		async recoverCrashedPairs(now: number) {
			if (isRuntimeInstallation(installation) && runtimeEntry(installation).unsweptAttempts?.size)
				return 0;
			return (
				(await write(async (tx) => {
					const jobs = await tx.all<{ job_id: string }>(
						sql`SELECT DISTINCT job_id FROM gallery_pair_member WHERE attempt IS NOT NULL`,
					);
					let count = 0;
					for (const { job_id } of jobs)
						count += (await settle(firstPairWork, tx, job_id, now, "interrupted")).length;
					return count;
				})) ?? 0
			);
		},
	};
}
