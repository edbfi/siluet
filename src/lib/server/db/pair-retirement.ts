import { isDeepStrictEqual } from "node:util";
import { sql } from "drizzle-orm";
import { resultExpiresAt } from "../services/jobs/result-window";
import { capture } from "../services/queue/contracts/original-delivery";
import { deliveryRevision } from "./delivery-revision";
import type { ImageJob } from "./image-job-store";
import type { Installation, InstallationTransaction } from "./installation";
import { deliveryIdentity } from "./job-delivery";
import {
	firstPairWork,
	type PairMember,
	scheduledRetirement,
	seedanceCompletionWork,
} from "./pair-completion";
import {
	damageRetry,
	type PairRetry,
	type RetirementSource,
	type SeedanceRetry,
} from "./pair-retry";
import { providerStore } from "./provider-store";
import { saveBackoff } from "./save-retry";

export type Retirement = {
	kind: "promoted" | "rejected";
	position: 1 | 2;
	generation: number;
	role: "video" | "image";
	revision: string;
	attempt: string;
	digest: string;
	survivor: string;
	rank: number;
	token: string;
	candidate?: { size: number; reason: "decode" | "container" };
	classifiedAt?: number;
	retryDue?: number;
};

export function liveRetirementRetry(
	job: ImageJob,
	retirement: Retirement,
	cutoff: number | null,
	now: number,
	tries: 1 | 2,
) {
	const { classifiedAt, retryDue } = retirement;
	const end = Math.min(cutoff ?? 0, resultExpiresAt(job) ?? 0);
	return (
		retirement.kind === "rejected" &&
		!!retirement.candidate &&
		classifiedAt !== undefined &&
		retryDue !== undefined &&
		Number.isSafeInteger(now) &&
		Number.isSafeInteger(classifiedAt) &&
		Number.isSafeInteger(retryDue) &&
		Number.isSafeInteger(end) &&
		classifiedAt >= (job.submission_recorded_at ?? Infinity) &&
		classifiedAt <= now &&
		retryDue === classifiedAt + saveBackoff[tries - 1] &&
		Math.max(now, retryDue) < end
	);
}
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

// Validate both the displaced revision and the survivor. Only the candidate's
// writer can own the remaining charge, regardless of which original won.
export async function authenticRetirement(
	tx: Pick<InstallationTransaction, "get">,
	job: ImageJob,
	m: {
		generation: number;
		position: 1 | 2;
		rank: number | null;
		staging_token: string | null;
		bytes: number | null;
		original: string | null;
		writing_attempt: string | null;
		classification: string | null;
		details: string | null;
		cutoff: number | null;
	},
	r: Retirement,
	available?: (retirement: Retirement) => boolean,
) {
	if (!r) return false;
	// A malformed delay cannot schedule work or block local cleanup. Strip
	// each timing key once so duplicate keys still fail the identity check.
	if (m.details !== JSON.stringify({ retryUntil: m.cutoff, retirement: r })) {
		const stripped = await tx.get<{ details: string }>(sql`SELECT json_remove(${m.details},
			'$.retirement.retryDue','$.retirement.classifiedAt') AS details`);
		const { classifiedAt: _at, retryDue: _due, ...identity } = r;
		if (stripped?.details !== JSON.stringify({ retryUntil: m.cutoff, retirement: identity }))
			return false;
		delete r.classifiedAt;
		delete r.retryDue;
	}
	if (
		Object.keys(r).filter((k) => k !== "candidate" && k !== "classifiedAt" && k !== "retryDue")
			.length !== 10 ||
		(r.candidate !== undefined &&
			(!r.candidate ||
				r.kind !== "rejected" ||
				Object.keys(r.candidate).length !== 2 ||
				!Number.isSafeInteger(r.candidate.size) ||
				r.candidate.size < 1 ||
				r.candidate.size > capture.bytes ||
				!(r.candidate.reason === "decode" || r.candidate.reason === "container"))) ||
		typeof r.attempt !== "string" ||
		typeof r.digest !== "string" ||
		r.generation !== m.generation ||
		r.position !== m.position ||
		r.role !== (m.position === 1 ? "video" : "image") ||
		r.rank !== m.rank ||
		!m.rank ||
		!Number.isSafeInteger(r.rank) ||
		r.token !== m.staging_token ||
		m.bytes !== capture.bytes ||
		r.survivor !== m.original ||
		r.revision === m.original ||
		!uuid.test(r.attempt) ||
		!/^[a-f0-9]{64}$/.test(r.digest) ||
		r.attempt === m.writing_attempt ||
		r.revision !== deliveryRevision(job, r.attempt, m.position, r.digest) ||
		(r.kind === "promoted"
			? r.token !== m.writing_attempt || m.classification === "pending"
			: r.kind !== "rejected" || r.token !== r.attempt || m.classification !== "damaged")
	)
		return false;
	if (available) return available(r);
	return !!(await tx.get(sql`SELECT 1 FROM gallery_original_removal WHERE job_id=${job.id} AND revision=${r.revision}
		AND NOT EXISTS (SELECT 1 FROM gallery_original WHERE revision=${r.revision} OR writing_attempt=${r.attempt})
		AND NOT EXISTS (SELECT 1 FROM image_job WHERE save_attempt=${r.attempt})
		AND NOT EXISTS (SELECT 1 FROM gallery_pair_member WHERE attempt=${r.attempt} OR revision=${r.revision})
		AND NOT EXISTS (SELECT 1 FROM gallery_staging WHERE attempt=${r.attempt} AND position<>${r.rank})`));
}

export type BoundRetirement = {
	job: ImageJob;
	retirement: Retirement;
	cause: PairMember["cause"];
	cutoff: number | null;
	tries: number;
	available: number | null;
	survivor: { size: number; digest: string; file_identity: string };
};
type Inspection = {
	survivor?: string;
	candidate?: string;
	unchanged: (removed: boolean) => Promise<boolean>;
};
type Removal = (file: Pick<Retirement, "position" | "revision">) => Promise<void>;
export type SeedanceRetirement = BoundRetirement & { member: PairMember };

export function pairRetirements(installation: Installation, enabled: () => boolean) {
	return retirementStore(installation, enabled, "happywan", (row) => row);
}

// Keep terminal cleanup separate even when a damaged candidate's retry expired.
export function seedanceRetirements(
	installation: Installation,
	enabled: () => boolean,
	dropCaptured: (id: string, position: 1 | 2, revision: string) => void,
	source?: RetirementSource,
) {
	const retry = source && { ...source, credentials: providerStore(installation) };
	const store = retirementStore(
		installation,
		enabled,
		source ? "retry" : "terminal",
		(row, member) => ({
			...row,
			member,
		}),
		dropCaptured,
	);
	return {
		pending: store.pending,
		finish: (row: SeedanceRetirement, remove: Removal, guard: Inspection, signal: AbortSignal) =>
			store.finish(row, remove, guard, retry, signal),
	};
}

function released(
	m: PairMember,
	identity: string | undefined,
	lost: boolean,
	cutoff: number | null,
	attempt?: { rank: number; due: number },
): PairMember {
	const { retirement: _, ...prior } = m;
	return {
		...prior,
		rank: attempt?.rank ?? null,
		bytes: attempt ? 0 : null,
		staging_token: null,
		cutoff,
		details: JSON.stringify({
			retryUntil: cutoff,
			previousRevision: attempt ? m.original : undefined,
		}),
		file_identity: identity ?? m.file_identity,
		due: attempt?.due ?? null,
		hold: lost || attempt ? null : m.hold,
		...(lost && {
			available: 0,
			outcome: "unavailable",
			revision: null,
			width: null,
			height: null,
			saved_at: null,
			duration_ms: null,
		}),
	};
}

function retirementStore<T extends BoundRetirement & { member?: PairMember }>(
	installation: Installation,
	enabled: () => boolean,
	family: "happywan" | "terminal" | "retry",
	snapshot: (row: BoundRetirement, member: PairMember) => T,
	dropCaptured?: (id: string, position: 1 | 2, revision: string) => void,
) {
	const seedance = family !== "happywan";
	const read = seedance ? seedanceCompletionWork : firstPairWork;
	return {
		async pending() {
			if (!enabled()) return [];
			return installation.use((db) =>
				db.transaction(async (tx) => {
					const jobs = await tx.all<{ job_id: string }>(
						sql`SELECT DISTINCT job_id FROM gallery_original_removal`,
					);
					const rows: T[] = [];
					for (const { job_id } of jobs) {
						const work = await read(tx, job_id, Number.MAX_SAFE_INTEGER, "settle");
						if (!work) continue;
						for (const member of work.members) {
							const { retirement, cause, cutoff, tries, available, size, digest, file_identity } =
								member;
							if (
								retirement &&
								(!seedance || !!retirement.candidate === (family === "retry")) &&
								size &&
								digest &&
								file_identity
							)
								rows.push(
									snapshot(
										{
											job: work.job,
											retirement,
											cause,
											cutoff,
											tries,
											available,
											survivor: { size, digest, file_identity },
										},
										member,
									),
								);
						}
					}
					return enabled() ? rows : [];
				}),
			);
		},
		async finish(
			input: T,
			unlinkAndSync: Removal,
			guard?: Inspection,
			retry?: PairRetry | SeedanceRetry,
			signal?: AbortSignal,
		) {
			const expected = structuredClone(input);
			const { job, retirement: r, survivor } = expected;
			const inspected = family === "terminal" ? undefined : guard;
			const id = job.id;
			const withdrawn = new Error("Retirement retry withdrawn");
			let unlinked = false;
			const check = async () => {
				signal?.throwIfAborted();
				if (!enabled() || (guard && !(await guard.unchanged(unlinked))) || !enabled())
					throw Error("Pair retirement changed");
				signal?.throwIfAborted();
			};
			function active() {
				signal?.throwIfAborted();
				if (!enabled()) throw Error("Pair cleanup stopped");
			}
			const settle = (access?: PairRetry | SeedanceRetry) =>
				installation.use(async (db) => {
					let committed: { members: PairMember[]; bind?: () => void } | undefined;
					const complete = (bind?: () => void) => {
						if (bind) bind();
						else dropCaptured?.(id, r.position, r.kind === "promoted" ? r.survivor : r.revision);
					};
					const commit = db.transaction(
						async (tx) => {
							const work = await read(tx, id, Number.MAX_SAFE_INTEGER, "settle");
							const m = work?.members.find((m) => m.position === r.position);
							if (
								!work ||
								!m?.details ||
								!isDeepStrictEqual(m.retirement, r) ||
								!isDeepStrictEqual(deliveryIdentity(job), deliveryIdentity(work.job)) ||
								m.cause !== expected.cause ||
								m.available !== expected.available ||
								m.file_identity !== survivor.file_identity ||
								m.digest !== survivor.digest ||
								m.size !== survivor.size ||
								(seedance &&
									(!guard ||
										!isDeepStrictEqual(m, expected.member) ||
										m.tries !== expected.tries ||
										m.cutoff !== expected.cutoff)) ||
								!!r.candidate !== !!inspected
							)
								throw Error("Stale pair retirement");
							await check();
							const lost = !!inspected && !inspected.survivor;
							const attempt =
								access &&
								!lost &&
								r.classifiedAt !== undefined &&
								scheduledRetirement(work.job, m, seedance ? r.classifiedAt : access.now())
									? await damageRetry(
											tx,
											access,
											work.job,
											m,
											r.revision,
											r.classifiedAt,
											r.survivor,
										)
									: undefined;
							// If the prior disappeared, reverse the retirement. Keep the candidate
							// charged until the next pass syncs removal of the displaced prior.
							const keep = lost && inspected?.candidate && r.candidate;
							active();
							const cutoff =
								attempt && seedance
									? Math.min(m.cutoff ?? 0, resultExpiresAt(work.job) ?? 0)
									: m.cutoff;
							let target: PairMember;
							// Seedance pins every displaced path through a withdrawal fallback.
							if (!keep && (!seedance || !unlinked)) {
								await check();
								await unlinkAndSync({ position: r.position, revision: r.revision });
								unlinked = true;
								await check();
							}
							const removed = await tx.get(
								sql`DELETE FROM gallery_original_removal WHERE job_id=${id} AND revision=${r.revision} RETURNING revision`,
							);
							if (!removed) throw Error("Missing pair removal");
							if (keep) {
								if (!m.writing_attempt || !m.digest || !inspected?.candidate)
									throw Error("Missing displaced original identity");
								const replacement: Retirement = {
									kind: "promoted",
									position: r.position,
									generation: r.generation,
									role: r.role,
									revision: r.survivor,
									attempt: m.writing_attempt,
									digest: m.digest,
									survivor: r.revision,
									rank: r.rank,
									token: r.token,
								};
								target = {
									...m,
									retirement: replacement,
									original: r.revision,
									writing_attempt: r.attempt,
									size: keep.size,
									file_identity: inspected.candidate,
									digest: r.digest,
									reason: keep.reason,
									available: 1,
									outcome: "damaged",
									hold: "failed",
									details: JSON.stringify({ retryUntil: m.cutoff, retirement: replacement }),
								};
								await tx.run(sql`INSERT INTO gallery_original_removal VALUES(${id},${r.survivor})`);
								if (
									!(await tx.get(sql`UPDATE gallery_original SET available=1,revision=${r.revision},writing_attempt=${r.attempt},size=${keep.size},file_identity=${inspected.candidate},digest=${r.digest},reason=${keep.reason}
                            WHERE revision=${r.survivor} AND available=${m.available} AND classification='damaged'
                            AND file_identity=${m.file_identity} AND candidate=0 RETURNING revision`)) ||
									!(await tx.get(sql`UPDATE gallery_pair_member SET outcome='damaged',hold='failed',details=${target.details}
                            WHERE job_id=${id} AND position=${r.position} AND generation=${r.generation} AND cause=${m.cause} AND details=${m.details} RETURNING position`))
								)
									throw Error("Pair reversal changed");
							} else {
								if (
									!(await tx.get(
										sql`DELETE FROM gallery_staging WHERE job_id=${id} AND media_position=${r.position} AND position=${r.rank} AND attempt=${r.token} AND bytes=${capture.bytes} RETURNING position`,
									))
								)
									throw Error("Pair charge changed");
								target = released(m, guard?.survivor, lost, cutoff, attempt);
								if (inspected || (seedance && target.file_identity !== m.file_identity)) {
									if (
										!(await tx.get(sql`UPDATE gallery_original SET available=${target.available},file_identity=${target.file_identity}
                            WHERE revision=${r.survivor} AND file_identity=${m.file_identity} AND available=${m.available} AND candidate=0 RETURNING revision`))
									)
										throw Error("Pair survivor changed");
								}
								if (attempt)
									await tx.run(
										sql`INSERT INTO gallery_staging(position,job_id,media_position) VALUES(${attempt.rank},${id},${r.position})`,
									);
								const details = seedance
									? target.details
									: attempt
										? sql`json_object('retryUntil',${m.cutoff},'previousRevision',${r.survivor})`
										: sql`json_remove(details,'$.retirement')`;
								if (
									!(await tx.get(sql`UPDATE gallery_pair_member SET details=${details},due=${attempt?.due ?? null},hold=${lost || attempt ? null : m.hold},outcome=${target.outcome}
                        ${lost ? sql`,revision=NULL,width=NULL,height=NULL,saved_at=NULL,duration_ms=NULL` : sql.empty()}
                        WHERE job_id=${id} AND position=${r.position} AND generation=${r.generation} AND cause=${m.cause} AND details=${m.details} RETURNING position`))
								)
									throw Error("Pair retirement changed");
							}
							const after = await read(tx, id, Number.MAX_SAFE_INTEGER, "settle");
							const settled = after?.members.find((x) => x.position === r.position);
							if (
								!after ||
								!settled ||
								!isDeepStrictEqual(deliveryIdentity(after.job), deliveryIdentity(job)) ||
								settled.original !== (keep ? r.revision : r.survivor) ||
								settled.rank !== (keep ? r.rank : (attempt?.rank ?? null)) ||
								settled.due !== (attempt?.due ?? null) ||
								settled.tries !== m.tries ||
								(seedance &&
									!isDeepStrictEqual(
										after.members,
										work.members.map((member) => (member === m ? target : member)),
									))
							)
								throw Error("Pair retirement did not commit");
							if (attempt) {
								const valid = await attempt.valid();
								active();
								if (!valid) throw withdrawn;
							}
							await check();
							if (seedance && attempt) {
								const current = attempt.current();
								active();
								if (!current) throw withdrawn;
							}
							if (seedance) committed = { members: after.members, bind: attempt?.bind };
							return attempt?.bind;
						},
						{ behavior: "immediate" },
					);
					const bind = await commit.catch(async (error: unknown) => {
						// A lost commit reply must not orphan the private link. Check the
						// exact result while other callers are still outside installation.use.
						if (committed) {
							const work = await read(db, id, Number.MAX_SAFE_INTEGER, "settle");
							if (
								work &&
								isDeepStrictEqual(deliveryIdentity(work.job), deliveryIdentity(job)) &&
								isDeepStrictEqual(work.members, committed.members)
							)
								complete(committed.bind);
						}
						throw error;
					});
					complete(bind);
				});
			try {
				await settle(retry);
			} catch (error) {
				if (error !== withdrawn) throw error;
				await settle();
			}
		},
	};
}
