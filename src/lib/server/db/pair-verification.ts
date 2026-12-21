import { isDeepStrictEqual } from "node:util";
import { sql } from "drizzle-orm";
import type { Classification } from "./gallery-original";
import type { Installation, InstallationTransaction } from "./installation";
import { deliveryIdentity } from "./job-delivery";
import { firstPairWork } from "./pair-completion";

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
	| { kind: "classify"; signature: string; result: PairClassification; savedAt: number };

// Local verification has no retrieval authority. Neither the provider clock
// nor access to the original credential determines whether bytes are intact.
const local = (tx: InstallationTransaction, id: string) =>
	firstPairWork(tx, id, Number.MAX_SAFE_INTEGER, "settle");
function file(work: Work, member: Member): PairFile | undefined {
	const { position, original, file_identity, size, digest, available } = member;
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

export function pairOriginals(installation: Installation, enabled: () => boolean) {
	async function current(tx: InstallationTransaction, row: PairFile) {
		const work = await local(tx, row.job_id);
		const target = work?.members.find((m) => m.position === row.position);
		if (!enabled() || !work || !target || !isDeepStrictEqual(file(work, target), row))
			throw Error("Stale pair original");
		return { work, target };
	}
	return {
		async pending(row: PairFile) {
			const expected = structuredClone(row);
			if (expected.member.classification !== "pending") throw Error("Already classified");
			await installation.use((db) => db.transaction((tx) => current(tx, expected)));
			return expected;
		},
		async scan(pendingOnly = true) {
			if (!enabled()) return [];
			return installation.use((db) =>
				db.transaction(async (tx) => {
					const rows: PairFile[] = [];
					const jobs = await tx.all<{ job_id: string }>(
						sql`SELECT DISTINCT m.job_id FROM gallery_pair_member m JOIN gallery_original o ON o.job_id=m.job_id AND o.position=m.position WHERE o.available=1 AND o.candidate=0 ${pendingOnly ? sql`AND o.classification='pending'` : sql.empty()}`,
					);
					for (const { job_id } of jobs) {
						const work = await local(tx, job_id);
						if (!work) continue;
						for (const member of work.members) {
							if (member.attempt || (pendingOnly && member.classification !== "pending")) continue;
							const row = file(work, member);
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
		) {
			const { job_id: id, position, revision, member } = row;
			const check = async () => {
				signal?.throwIfAborted();
				if (!enabled() || !(await unchanged()) || !enabled()) throw Error("Pair file changed");
				signal?.throwIfAborted();
			};
			return installation.use((db) =>
				db.transaction(
					async (tx) => {
						const { work, target } = await current(tx, row);
						await check();
						const expected = { ...member };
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
							const { result, savedAt } = change;
							if (member.classification !== "pending") throw Error("Already classified");
							expected.file_identity = change.signature;
							expected.classification = result.classification;
							if (result.classification === "verified") {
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
						const original =
							await tx.get(sql`UPDATE gallery_original SET classification=${expected.classification},reason=${expected.reason},available=${expected.available},file_identity=${expected.file_identity}
					WHERE revision=${revision} AND file_identity=${row.file_identity} AND available=1 AND candidate=0 RETURNING revision`);
						const updated =
							change.kind === "restored" ||
							(await tx.get(sql`UPDATE gallery_pair_member SET details=${expected.details},due=${expected.due},outcome=${expected.outcome},hold=${expected.hold},tries=${expected.tries},
					revision=${expected.revision},width=${expected.width},height=${expected.height},saved_at=${expected.saved_at},duration_ms=${expected.duration_ms}
					WHERE job_id=${id} AND position=${position} AND generation=1 AND due IS ${member.due} AND attempt IS NULL RETURNING position`));
						const after = await local(tx, id);
						if (
							!original ||
							!updated ||
							!after ||
							!isDeepStrictEqual(deliveryIdentity(after.job), row.identity) ||
							!isDeepStrictEqual(
								after.members,
								work.members.map((m) => (m === target ? expected : m)),
							)
						)
							throw Error("Pair availability was not recorded");
						await check();
					},
					{ behavior: "immediate" },
				),
			);
		},
	};
}
