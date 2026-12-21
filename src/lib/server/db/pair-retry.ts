import { sql } from "drizzle-orm";
import { isFresh } from "../../shared/providers/inventory";
import { resultExpiresAt } from "../services/jobs/result-window";
import type { ImageJob } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import { firstPairWork, type PairMember } from "./pair-completion";
import { type PairSlot, pairAuthority } from "./pair-staging";
import { saveBackoff, saveTryLimit } from "./save-retry";

export type PairRetry = {
	now: () => number;
	readable: (job: ImageJob, tx: InstallationTransaction) => Promise<boolean>;
	available: (
		job: ImageJob,
		position: 1 | 2,
		revision: string,
		time: number,
		generation: number,
		cause: PairMember["cause"],
	) => Promise<boolean>;
	bind: (id: string, revision: string, slot: PairSlot, floor: number) => void;
};

// The recovery shortlist can authorize a waiting rank, never a download.
// Recheck the live listing, original key, deadline and source on each side of the write.
export async function damageRetry(
	tx: InstallationTransaction,
	access: PairRetry | undefined,
	job: ImageJob,
	member: Pick<PairMember, "generation" | "cause" | "position" | "tries" | "cutoff">,
	revision: string,
	classifiedAt: number,
	previousRevision = revision,
) {
	const { position, tries, cutoff } = member;
	if (
		!access ||
		tries < 1 ||
		tries >= saveTryLimit ||
		!Number.isSafeInteger(classifiedAt) ||
		classifiedAt < (job.submission_recorded_at ?? Infinity)
	)
		return;
	const due = classifiedAt + saveBackoff[tries - 1];
	const end = Math.min(cutoff ?? 0, resultExpiresAt(job) ?? 0);
	if (!Number.isSafeInteger(due) || due >= end) return;
	let latest = classifiedAt;
	const valid = async () => {
		const time = access.now();
		if (!Number.isSafeInteger(time) || time < latest || time >= end) return false;
		const work = await firstPairWork(tx, job.id, time);
		const grant = work && (await pairAuthority(tx, work, time, "retrieve", job));
		if (!grant || !(await access.readable(work.job, tx))) return false;
		latest = access.now();
		return (
			Number.isSafeInteger(latest) &&
			latest >= time &&
			latest < end &&
			isFresh(grant.checkedAt, latest) &&
			(await access.available(
				work.job,
				position,
				revision,
				latest,
				member.generation,
				member.cause,
			))
		);
	};
	if (!(await valid())) return;
	const row = await tx.get<{ tail: number }>(
		sql`SELECT COALESCE(MAX(position),0)+1 AS tail FROM gallery_staging`,
	);
	if (!row || !Number.isSafeInteger(row.tail) || row.tail < 1) return;
	return {
		due,
		rank: row.tail,
		valid,
		bind: () =>
			access.bind(
				job.id,
				revision,
				{
					position,
					rank: row.tail,
					due,
					tries,
					generation: member.generation,
					cause: member.cause,
					previousRevision,
				},
				latest,
			),
	};
}
