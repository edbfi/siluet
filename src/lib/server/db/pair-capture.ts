import { sql } from "drizzle-orm";
import { resultExpiresAt } from "../services/jobs/result-window";
import { capture } from "../services/queue/contracts/original-delivery";
import { deliveryRevision } from "./delivery-revision";
import type { Identity } from "./gallery-original";
import type { Installation, InstallationTransaction } from "./installation";
import { firstPairWork } from "./pair-completion";
import { narrowPairIntent } from "./pair-intent";
import { claimedPairWork, type PairWriter, pairAuthority } from "./pair-staging";

export type PairCapture = {
	writer: PairWriter;
	current: () => number;
	readable: (tx: InstallationTransaction) => Promise<boolean>;
	expiresAt: number;
};

// File ownership transfers to the database only when the member and
// its exact charge move together. A candidate keeps the charge through retirement.
export async function commitPairCapture(
	installation: Installation,
	claim: PairCapture,
	file: Identity,
	unchanged: () => Promise<boolean>,
) {
	const { current, readable, expiresAt } = claim;
	const writer = { ...claim.writer, job: { ...claim.writer.job } };
	const { job, position, token, rank, due, tries, previousRevision } = writer;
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
					const cutoff = work.members.find((m) => m.position === position)?.cutoff;
					const retryUntil = Math.min(
						expiresAt,
						resultExpiresAt(work.job) ?? 0,
						cutoff ?? Infinity,
					);
					const original =
						await tx.get(sql`INSERT INTO gallery_original(job_id,position,revision,writing_attempt,kind,size,file_identity,digest,classification,available,candidate)
				VALUES(${id},${position},${file.revision},${token},${position === 1 ? "video" : "image"},${file.size},${file.file_identity},${file.digest},'pending',1,${Number(!!previousRevision)}) RETURNING revision`);
					const member =
						await tx.get(sql`UPDATE gallery_pair_member SET outcome=${previousRevision ? "damaged" : "captured"},due=NULL,attempt=NULL,claimed_at=NULL,details=${JSON.stringify({ retryUntil, previousRevision })}
				WHERE job_id=${id} AND position=${position} AND generation=${writer.generation} AND cause=${writer.cause} AND attempt=${token} AND claimed_at=${writer.claimedAt} AND tries=${tries} AND due=${due} RETURNING position`);
					const charge =
						previousRevision ||
						(await tx.get(
							sql`DELETE FROM gallery_staging WHERE position=${rank} AND job_id=${id} AND media_position=${position} AND attempt=${token} AND bytes=${capture.bytes} RETURNING position`,
						));
					if (!original || !member || !charge) throw Error("Pair capture did not commit");
					if (retryUntil !== cutoff)
						await narrowPairIntent(tx, work.job, work.members, {
							cutoffs: { [position]: retryUntil },
						});
					const time = current();
					const finished = await firstPairWork(tx, id, time, "commit");
					if (
						!finished?.members.some(
							(m) =>
								m.position === position &&
								m.generation === writer.generation &&
								m.cause === writer.cause &&
								(previousRevision ? m.candidate?.revision : m.original) === file.revision &&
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
