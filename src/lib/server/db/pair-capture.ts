import { isDeepStrictEqual } from "node:util";
import { sql } from "drizzle-orm";
import { resultExpiresAt } from "../services/jobs/result-window";
import { capture } from "../services/queue/contracts/original-delivery";
import { deliveryRevision } from "./delivery-revision";
import type { Identity } from "./gallery-original";
import type { Installation, InstallationTransaction } from "./installation";
import { narrowPairIntent } from "./pair-intent";
import { type PairWriter, pairCaptureReaders } from "./pair-staging";

export type PairCapture = {
	writer: PairWriter;
	current: () => number;
	readable: (tx: InstallationTransaction) => Promise<boolean>;
	expiresAt: number;
};

export const commitPairCapture = commit.bind(null, "happywan");
export const commitSeedancePairCapture = commit.bind(null, "seedance");

// File ownership transfers to the database only when the member and
// its exact charge move together. A candidate keeps the charge through retirement.
async function commit(
	profile: "happywan" | "seedance",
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
	const { claimed, published } = pairCaptureReaders(installation, profile);
	const withdrawn = new Error("Pair capture withdrawn");
	try {
		return await installation.use((db) =>
			db.transaction(
				async (tx) => {
					const work = await claimed(tx, writer, current(), "commit");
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
					const details = JSON.stringify({ retryUntil, previousRevision });
					const original =
						await tx.get(sql`INSERT INTO gallery_original(job_id,position,revision,writing_attempt,kind,size,file_identity,digest,classification,available,candidate)
				VALUES(${id},${position},${file.revision},${token},${position === 1 ? "video" : "image"},${file.size},${file.file_identity},${file.digest},'pending',1,${Number(!!previousRevision)}) RETURNING revision`);
					const member =
						await tx.get(sql`UPDATE gallery_pair_member SET outcome=${previousRevision ? "damaged" : "captured"},due=NULL,attempt=NULL,claimed_at=NULL,details=${details}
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
					const finished = await published(tx, job, current());
					const target = finished?.members.find((m) => m.position === position);
					// Only the target may change in this transaction. A replacement
					// keeps the damaged original and the writer's exact staging charge.
					if (
						profile === "seedance" &&
						!isDeepStrictEqual(
							finished?.members,
							work.members.map((m) => {
								if (m.position !== position) return m;
								if (!previousRevision) return target;
								return {
									...m,
									due: null,
									attempt: null,
									claimed_at: null,
									cutoff: retryUntil,
									details,
									candidate: target?.candidate,
								};
							}),
						)
					)
						throw withdrawn;
					const saved = previousRevision ? target?.candidate : target;
					if (
						!target ||
						!saved ||
						target.generation !== writer.generation ||
						target.cause !== writer.cause ||
						target.tries !== tries ||
						target.cutoff !== retryUntil ||
						target.available !== 1 ||
						(previousRevision ? saved.revision : target.original) !== file.revision ||
						saved.classification !== "pending" ||
						saved.writing_attempt !== token ||
						saved.size !== file.size ||
						saved.file_identity !== file.file_identity ||
						saved.digest !== file.digest ||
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
