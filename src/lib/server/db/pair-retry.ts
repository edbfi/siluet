import { sql } from "drizzle-orm";
import { isFresh } from "../../shared/providers/inventory";
import { resultExpiresAt } from "../services/jobs/result-window";
import type { ImageJob } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import type { PairMember } from "./pair-completion";
import { type PairSlot, pairAuthority } from "./pair-staging";
import type { providerStore } from "./provider-store";
import { saveBackoff, saveTryLimit } from "./save-retry";

type Available = [
	job: ImageJob,
	position: 1 | 2,
	revision: string,
	time: number,
	generation: number,
	cause: PairMember["cause"],
];
type Bind = [id: string, revision: string, slot: PairSlot, floor: number];
export type PairRetry = {
	now: () => number;
	readable: (job: ImageJob, tx: InstallationTransaction) => Promise<boolean>;
	available: (...args: Available) => Promise<boolean>;
	bind: (...args: Bind) => void;
};
export type PairRetrySource = {
	now: () => number;
	available: (...args: [...Available, due: number]) => boolean;
	bind: (...args: [...Bind, deadline: { member: number; shared: number }]) => void;
};
export type SeedanceRetry = PairRetrySource & {
	credentials: ReturnType<typeof providerStore>;
};

// The recovery shortlist can authorize a waiting rank, never a download.
// Recheck the live listing, original key, deadline and source on each side of the write.
export async function damageRetry(
	tx: InstallationTransaction,
	access: PairRetry | SeedanceRetry | undefined,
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
	const seedance = "credentials" in access;
	let latest = classifiedAt;
	let shared = resultExpiresAt(job) ?? 0;
	let listedAt: number;
	const source = (time: number): Available => [
		job,
		position,
		revision,
		time,
		member.generation,
		member.cause,
	];
	// Check this sample before a sibling can advance the shared clock during I/O.
	if (seedance && !access.available(...source(classifiedAt), due)) return;
	const current = () => {
		if (!seedance) return true;
		const time = access.now();
		if (
			!Number.isSafeInteger(time) ||
			time < latest ||
			time >= Math.min(end, shared) ||
			due >= shared ||
			!isFresh(listedAt, time) ||
			!access.available(...source(time), due)
		)
			return false;
		latest = time;
		return true;
	};
	const valid = async () => {
		const time = access.now();
		if (!Number.isSafeInteger(time) || time < latest || time >= Math.min(end, shared)) return false;
		if (seedance && !access.available(...source(time), due)) return false;
		const grant = await pairAuthority(tx, job, time, seedance ? access.credentials : "happywan");
		if (!grant) return false;
		if (seedance) {
			latest = time;
			listedAt = grant.checkedAt;
			shared = Math.min(shared, resultExpiresAt(grant.job) ?? 0);
			return current();
		}
		if (!(await access.readable(grant.job, tx))) return false;
		latest = access.now();
		return (
			Number.isSafeInteger(latest) &&
			latest >= time &&
			latest < end &&
			isFresh(grant.checkedAt, latest) &&
			(await access.available(
				grant.job,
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
		current,
		bind() {
			const slot = {
				position,
				rank: row.tail,
				due,
				tries,
				generation: member.generation,
				cause: member.cause,
				previousRevision,
			};
			if (seedance) access.bind(job.id, revision, slot, latest, { member: end, shared });
			else access.bind(job.id, revision, slot, latest);
		},
	};
}
