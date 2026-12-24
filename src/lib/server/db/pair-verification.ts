import { isDeepStrictEqual } from "node:util";
import { sql } from "drizzle-orm";
import { type Classification, removeOriginals } from "./gallery-original";
import { currentCredential, type ImageJob } from "./image-job-store";
import type { Installation, InstallationTransaction } from "./installation";
import { deliveryIdentity } from "./job-delivery";
import { firstPairWork, seedanceCompletionWork } from "./pair-completion";
import {
	damageRetry,
	type PairRetry,
	type PairRetrySource,
	type SeedanceRetry,
} from "./pair-retry";
import { TemporaryProviderKeyError } from "./provider-key";
import { pairReplacementReader, providerStore } from "./provider-store";

export class StalePairOriginal extends Error {}

type Work = NonNullable<Awaited<ReturnType<typeof firstPairWork>>>;
type Member = Work["members"][number];
export type PairFile = {
	job_id: string;
	position: 1 | 2;
	revision: string;
	file_identity: string;
	size: number;
	digest: string;
	member: Member;
	identity: ReturnType<typeof deliveryIdentity>;
};
export type PairClassification =
	| Exclude<Classification, { classification: "verified" }>
	| { classification: "verified"; width: number; height: number; durationMs?: number };
type Change =
	| { kind: "missing" }
	| { kind: "restored"; signature: string }
	| { kind: "classify"; signature: string; result: PairClassification; now: () => number };

export function pairFile(work: Work, member: Member, replacement = false): PairFile | undefined {
	const { position, original, file_identity, size, digest, available } = member;
	if (replacement) {
		const candidate = member.candidate;
		if (!candidate) return;
		return {
			job_id: work.job.id,
			position,
			revision: candidate.revision,
			file_identity: candidate.file_identity,
			size: candidate.size,
			digest: candidate.digest,
			member,
			identity: deliveryIdentity(work.job),
		};
	}
	if (!original || !available || !file_identity || !size || !digest) return;
	return {
		job_id: work.job.id,
		position,
		revision: original,
		file_identity,
		size,
		digest,
		member,
		identity: deliveryIdentity(work.job),
	};
}

// Keep the charge on the candidate's writer until the displaced file is durably retired.
async function replace(
	tx: InstallationTransaction,
	expected: Member,
	change: Change,
	promote: boolean,
) {
	const member = { ...expected };
	const position = member.position;
	const c = member.candidate;
	const id = c?.job_id;
	if (
		!id ||
		!c ||
		!member.rank ||
		!member.original ||
		!member.writing_attempt ||
		!member.digest ||
		change.kind === "restored"
	)
		throw Error("Invalid pair replacement");
	const retiring = promote ? member.original : c.revision;
	const retirement: NonNullable<Member["retirement"]> = {
		kind: promote ? "promoted" : "rejected",
		position,
		generation: member.generation,
		role: position === 1 ? "video" : "image",
		rank: member.rank,
		token: c.writing_attempt,
		revision: retiring,
		survivor: promote ? c.revision : member.original,
		attempt: promote ? member.writing_attempt : c.writing_attempt,
		digest: promote ? member.digest : c.digest,
	};
	await removeOriginals(tx, id, retiring);
	delete expected.candidate;
	expected.retirement = retirement;
	expected.details = JSON.stringify({ retryUntil: member.cutoff, retirement });
	if (promote)
		Object.assign(expected, {
			original: c.revision,
			writing_attempt: c.writing_attempt,
			digest: c.digest,
			size: c.size,
			available: 1,
			classification: "pending",
			reason: null,
			hold: null,
		});
	else {
		expected.hold = member.available ? "failed" : null;
		if (change.kind === "classify" && change.result.classification === "damaged") expected.tries++;
	}
}

type Readable = (job: ImageJob, tx: InstallationTransaction) => Promise<boolean>;
export function pairOriginals(
	installation: Installation,
	enabled: (job?: ImageJob) => boolean,
	readable?: Readable,
	retry?: PairRetry,
) {
	return originalsFor(firstPairWork, installation, enabled, readable, retry);
}

export type PairFallback = { unchanged: () => Promise<boolean>; signature?: string };

// Generic inspection cannot reach either file while a replacement is pending or awaiting retirement.
export function seedancePairOriginals(
	installation: Installation,
	enabled: (job?: ImageJob) => boolean,
) {
	return originalsFor(seedanceCompletionWork, installation, enabled);
}

export function seedanceVerificationRecords(
	installation: Installation,
	enabled: () => boolean,
	source?: PairRetrySource,
) {
	const credentials = providerStore(installation);
	return originalsFor(
		seedanceCompletionWork,
		installation,
		enabled,
		pairReplacementReader(installation),
		source && { ...source, credentials },
		"classify",
	);
}

function originalsFor(
	read: typeof firstPairWork,
	installation: Installation,
	enabled: (job?: ImageJob) => boolean,
	readable?: Readable,
	retry?: PairRetry | SeedanceRetry,
	purpose: "inspect" | "classify" = "inspect",
) {
	// Local verification has no retrieval authority. Provider expiry and
	// credential access cannot decide whether captured bytes are intact.
	const local = (tx: InstallationTransaction, id: string) =>
		read(tx, id, Number.MAX_SAFE_INTEGER, "settle");
	const classifying = purpose === "classify";
	const inspectable = (member: Member, candidate: boolean) =>
		!member.retirement &&
		(read !== seedanceCompletionWork ||
			(!member.attempt && (!member.candidate || (classifying && candidate))));
	async function current(tx: InstallationTransaction, row: PairFile) {
		const work = await local(tx, row.job_id);
		const target = work?.members.find((m) => m.position === row.position);
		if (
			!work ||
			!enabled(work.job) ||
			!target ||
			!inspectable(target, row.revision === target.candidate?.revision) ||
			!isDeepStrictEqual(pairFile(work, target, row.revision !== row.member.original), row)
		)
			throw new StalePairOriginal("Stale pair original");
		return { work, target };
	}
	return {
		async checkInspection(row: PairFile) {
			await installation.use((db) => db.transaction((tx) => current(tx, row)));
		},
		async pending(row: PairFile) {
			const expected = structuredClone(row);
			if (
				expected.member.classification !== "pending" &&
				expected.member.candidate?.revision !== expected.revision
			)
				throw Error("Already classified");
			await installation.use((db) => db.transaction((tx) => current(tx, expected)));
			return expected;
		},
		async scan(mode: "pending" | "original" | "prior" = "pending", includeHeld = false) {
			const pendingOnly = mode === "pending";
			if (!enabled()) return [];
			return installation.use((db) =>
				db.transaction(async (tx) => {
					const rows: PairFile[] = [];
					const where = pendingOnly
						? sql`AND o.classification='pending'`
						: mode === "prior"
							? sql`AND o.classification='damaged' ${includeHeld ? sql.empty() : sql`AND m.due IS NOT NULL`}`
							: sql.empty();
					const jobs = await tx.all<{ job_id: string }>(
						sql`SELECT DISTINCT m.job_id FROM gallery_pair_member m JOIN gallery_original o ON o.job_id=m.job_id AND o.position=m.position WHERE o.available=1 ${where}`,
					);
					for (const { job_id } of jobs) {
						const work = await local(tx, job_id);
						if (!work) continue;
						for (const member of work.members) {
							if (
								!inspectable(member, pendingOnly) ||
								member.attempt ||
								(mode === "prior" &&
									(member.classification !== "damaged" ||
										member.candidate ||
										(!includeHeld && member.due === null))) ||
								(pendingOnly && !member.candidate && member.classification !== "pending")
							)
								continue;
							const row = pairFile(work, member, pendingOnly && !!member.candidate);
							if (row) rows.push(row);
						}
					}
					return enabled() ? rows : [];
				}),
			);
		},
		async change(
			row: PairFile,
			change: Change,
			unchanged: () => Promise<boolean>,
			signal?: AbortSignal,
			fallback?: PairFallback,
		): Promise<{ prior?: PairFile; fresh?: PairFile }> {
			const { job_id: id, position, revision, member } = row;
			const check = async () => {
				signal?.throwIfAborted();
				if (
					!enabled() ||
					!(await unchanged()) ||
					(fallback && !(await fallback.unchanged())) ||
					!enabled()
				)
					throw Error("Pair file changed");
				signal?.throwIfAborted();
			};
			const withdrawn = new Error("Pair retry withdrawn");
			const recorded = installation.use(async (db) => {
				const result = await db.transaction(
					async (tx) => {
						const { work, target } = await current(tx, row);
						await check();
						const expected = { ...member };
						const authorized = async () => {
							if (!readable) throw Error("Missing pair replacement authority check");
							return (
								!!(await tx.get(
									sql`SELECT 1 FROM image_job WHERE id=${id} AND ${currentCredential}`,
								)) && (await readable(work.job, tx))
							);
						};
						const replacement = member.candidate?.revision === revision;
						// Seedance observes the prior without changing it. Persist any
						// loss or restoration only with the final survivor decision.
						if (replacement && classifying && fallback) {
							if (fallback.signature) expected.file_identity = fallback.signature;
							else Object.assign(expected, { available: 0, outcome: "unavailable" });
						}
						// Inspect the prior before deferring. If it is lost, the only
						// intact copy can survive without a credential.
						const canReplace = () =>
							authorized().catch((error) => {
								if (!fallback && error instanceof TemporaryProviderKeyError) return false;
								throw error;
							});
						const promote =
							replacement &&
							change.kind === "classify" &&
							(!expected.available ||
								(change.result.classification === "verified" && (await canReplace())));
						// Inspect a prior only if it would survive. Retry the decision with its identity pinned.
						if (replacement && expected.available && !promote && !fallback) {
							const prior = pairFile(work, target);
							if (!prior) throw Error("Missing pair fallback");
							return { prior, bind: undefined };
						}
						// The candidate still owns a physical charge. Qualify its retry now,
						// but defer granting a runnable rank until retirement commits.
						const classifiedAt =
							change.kind === "classify" && change.result.classification === "damaged"
								? change.now()
								: undefined;
						const timed =
							replacement &&
							!promote &&
							expected.available &&
							member.tries < 2 &&
							classifiedAt !== undefined
								? await damageRetry(
										tx,
										retry,
										work.job,
										{ ...member, tries: member.tries + 1 },
										revision,
										classifiedAt,
									)
								: undefined;
						const needsKey = promote && expected.available === 1;
						if (replacement && classifying) await check();
						if (replacement) await replace(tx, expected, change, promote);
						if (
							timed &&
							expected.retirement &&
							member.candidate &&
							change.kind === "classify" &&
							change.result.classification === "damaged"
						) {
							Object.assign(expected.retirement, {
								classifiedAt,
								retryDue: timed.due,
								candidate: { size: member.candidate.size, reason: change.result.reason },
							});
							expected.details = JSON.stringify({
								retryUntil: member.cutoff,
								retirement: expected.retirement,
							});
						}
						if (!replacement || promote) {
							if (change.kind === "restored") expected.file_identity = change.signature;
							else if (change.kind === "missing") {
								if (member.attempt) throw Error("Active replacement");
								if (member.due !== null) {
									expected.due = null;
									if (!member.cleanup) {
										if (
											!(await tx.get(
												sql`DELETE FROM gallery_staging WHERE position=${member.rank} AND job_id=${id} AND media_position=${position} AND attempt IS NULL AND bytes=0 RETURNING position`,
											))
										)
											throw Error("Pair rank changed");
										expected.rank = null;
										expected.bytes = null;
										expected.details = JSON.stringify({ retryUntil: member.cutoff });
									}
								}
								Object.assign(expected, {
									available: 0,
									outcome: "unavailable",
									hold: null,
									revision: null,
									width: null,
									height: null,
									duration_ms: null,
									saved_at: null,
								});
							} else {
								const { result } = change;
								if (expected.classification !== "pending") throw Error("Already classified");
								expected.file_identity = change.signature;
								expected.classification = result.classification;
								if (result.classification === "verified") {
									const savedAt = change.now();
									if (!Number.isSafeInteger(savedAt) || savedAt < 0)
										throw Error("Invalid local Save time");
									Object.assign(expected, {
										outcome: "saved",
										revision,
										width: result.width,
										height: result.height,
										saved_at: savedAt,
										duration_ms: result.durationMs ?? null,
									});
								} else {
									expected.outcome = result.classification;
									expected.reason = result.reason;
									if (result.classification === "damaged") {
										expected.hold = "failed";
										expected.tries++;
									}
								}
							}
						}
						const attempt =
							!replacement && classifiedAt !== undefined
								? await damageRetry(tx, retry, work.job, expected, revision, classifiedAt)
								: undefined;
						if (attempt) {
							const { rank, due } = attempt;
							if (
								!(await tx.get(
									sql`INSERT INTO gallery_staging(position,job_id,media_position) VALUES(${rank},${id},${position}) RETURNING position`,
								))
							)
								throw Error("Pair retry was not staged");
							Object.assign(expected, {
								rank,
								due,
								bytes: 0,
								hold: null,
								details: JSON.stringify({
									retryUntil: member.cutoff,
									previousRevision: revision,
								}),
							});
						}
						const original =
							replacement && !promote
								? !classifying ||
									(await tx.get(sql`UPDATE gallery_original SET available=${expected.available},file_identity=${expected.file_identity}
								WHERE revision=${member.original} AND file_identity=${member.file_identity} AND available=1 AND candidate=0 RETURNING revision`))
								: await tx.get(sql`UPDATE gallery_original SET candidate=0,classification=${expected.classification},reason=${expected.reason},available=${expected.available},file_identity=${expected.file_identity}
					WHERE revision=${revision} AND file_identity=${row.file_identity} AND available=1 AND candidate=${Number(replacement)} RETURNING revision`);
						const updated =
							change.kind === "restored" ||
							(await tx.get(sql`UPDATE gallery_pair_member SET details=${expected.details},due=${expected.due},outcome=${expected.outcome},hold=${expected.hold},tries=${expected.tries},
					revision=${expected.revision},width=${expected.width},height=${expected.height},saved_at=${expected.saved_at},duration_ms=${expected.duration_ms}
					WHERE job_id=${id} AND position=${position} AND generation=${member.generation} AND cause=${member.cause} AND due IS ${member.due} AND attempt IS NULL RETURNING position`));
						const after = await local(tx, id);
						if (
							!original ||
							!updated ||
							(needsKey && !(await authorized())) ||
							!after ||
							!isDeepStrictEqual(deliveryIdentity(after.job), row.identity) ||
							!isDeepStrictEqual(
								after.members,
								work.members.map((m) => (m === target ? expected : m)),
							)
						)
							throw Error("Pair availability was not recorded");
						await check();
						const grant = attempt ?? timed;
						if (grant) {
							const valid = await grant.valid();
							if (!enabled()) throw Error("Pair verification stopped");
							signal?.throwIfAborted();
							if (!valid) throw withdrawn;
							await check();
							if (!grant.current()) throw withdrawn;
							signal?.throwIfAborted();
						}
						if (read === seedanceCompletionWork && !enabled(after.job))
							throw new StalePairOriginal("Stale pair original");
						return {
							bind: attempt?.bind,
							...(expected.candidate && { fresh: pairFile(after, expected, true) }),
						};
					},
					{ behavior: "immediate" },
				);
				// Publish the committed rank before the next queued scan sees it.
				const { bind, ...fresh } = result;
				bind?.();
				return fresh;
			});
			return recorded.catch((error) => {
				// Withdrawal rolls back the rank. Omit retry on the second pass
				// so reauthentication can only record the local finding.
				if (error !== withdrawn) throw error;
				return originalsFor(read, installation, enabled, readable, undefined, purpose).change(
					row,
					change,
					unchanged,
					signal,
					fallback,
				);
			});
		},
	};
}
