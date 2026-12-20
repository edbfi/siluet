import { sql } from "drizzle-orm";
import { resultExpiresAt } from "../services/jobs/result-window";
import { capture } from "../services/queue/contracts/original-delivery";
import { deliveryRevision } from "./delivery-revision";
import type { Identity, OriginalRow } from "./gallery-original";
import type { Installation, InstallationTransaction } from "./installation";
import { firstPairWork } from "./pair-completion";
import { claimedPairWork, type PairWriter, pairAuthority } from "./pair-staging";

export type PairCapture = {
	writer: PairWriter;
	current: () => number;
	readable: (tx: InstallationTransaction) => Promise<boolean>;
	expiresAt: number;
};

// File ownership transfers to the database only when the member and
// its exact charge move together. No preview or replacement at this stage.
export async function commitPairCapture(
	installation: Installation,
	claim: PairCapture,
	file: Identity,
	unchanged: () => Promise<boolean>,
) {
	const { current, readable, expiresAt } = claim;
	const writer = { ...claim.writer, job: { ...claim.writer.job } };
	const { job, position, token, rank, due, tries } = writer;
	const id = job.id;
	if (
		file.size > capture.bytes ||
		file.revision !== deliveryRevision(job, token, position, file.digest)
	)
		return false;
	const withdrawn = new Error("Pair capture withdrawn");
	try {
		return await installation.use((db) =>
			db.transaction(
				async (tx) => {
					const work = await claimedPairWork(tx, writer, current(), "commit");
					if (
						!work ||
						!(await readable(tx)) ||
						!(await unchanged()) ||
						!Number.isSafeInteger(current())
					)
						return false;
					const retryUntil = Math.min(expiresAt, resultExpiresAt(work.job) ?? 0);
					const original =
						await tx.get(sql`INSERT INTO gallery_original(job_id,position,revision,writing_attempt,kind,size,file_identity,digest,classification,available,candidate)
				VALUES(${id},${position},${file.revision},${token},${position === 1 ? "video" : "image"},${file.size},${file.file_identity},${file.digest},'pending',1,0) RETURNING revision`);
					const member =
						await tx.get(sql`UPDATE gallery_pair_member SET outcome='captured',due=NULL,attempt=NULL,claimed_at=NULL,details=${JSON.stringify({ retryUntil })}
				WHERE job_id=${id} AND position=${position} AND generation=1 AND attempt=${token} AND claimed_at=${writer.claimedAt} AND tries=${tries} AND due=${due} RETURNING position`);
					const charge = await tx.get(
						sql`DELETE FROM gallery_staging WHERE position=${rank} AND job_id=${id} AND media_position=${position} AND attempt=${token} AND bytes=${capture.bytes} RETURNING position`,
					);
					if (!original || !member || !charge) throw Error("Pair capture did not commit");
					const time = current();
					const finished = await firstPairWork(tx, id, time, "commit");
					if (
						!finished?.members.some(
							(m) =>
								m.position === position &&
								m.original === file.revision &&
								m.available === 1 &&
								m.tries === tries,
						) ||
						!(await pairAuthority(tx, finished, time, "commit", job)) ||
						!(await readable(tx)) ||
						!(await unchanged()) ||
						!Number.isSafeInteger(current())
					)
						throw withdrawn;
					return true;
				},
				{ behavior: "immediate" },
			),
		);
	} catch (error) {
		if (error !== withdrawn) throw error;
		return false;
	}
}

// A local scan needs the seals and original identity. No provider, key or
// clock is needed. It never grants permission to fetch missing bytes.
export function pairOriginals(installation: Installation, enabled: () => boolean) {
	const local = (tx: InstallationTransaction, id: string) =>
		firstPairWork(tx, id, Number.MAX_SAFE_INTEGER, "settle");
	return {
		pending: () =>
			installation.use((db) =>
				db.transaction(async (tx) => {
					const rows: OriginalRow[] = [];
					if (!enabled()) return rows;
					const jobs = await tx.all<{ job_id: string }>(
						sql`SELECT DISTINCT job_id FROM gallery_pair_member WHERE outcome='captured'`,
					);
					for (const { job_id } of jobs) {
						const work = await local(tx, job_id);
						if (!work) continue;
						rows.push(
							...(await tx.all<OriginalRow>(
								sql`SELECT * FROM gallery_original WHERE job_id=${job_id} AND available=1 ORDER BY position`,
							)),
						);
					}
					return enabled() ? rows : [];
				}),
			),
		missing: (row: OriginalRow) =>
			installation.use((db) =>
				db.transaction(
					async (tx) => {
						const { job_id, position, revision } = row;
						const work = await local(tx, job_id);
						if (
							!enabled() ||
							!work?.members.some(
								(m) => m.position === position && m.original === revision && m.available === 1,
							)
						)
							return;
						const original = await tx.get(
							sql`UPDATE gallery_original SET available=0 WHERE revision=${revision} AND file_identity=${row.file_identity} AND available=1 RETURNING revision`,
						);
						if (!original) return;
						const member = await tx.get(
							sql`UPDATE gallery_pair_member SET outcome='unavailable' WHERE job_id=${job_id} AND position=${position} AND outcome='captured' RETURNING position`,
						);
						if (!member || !enabled()) throw Error("Pair availability was not recorded");
					},
					{ behavior: "immediate" },
				),
			),
	};
}
