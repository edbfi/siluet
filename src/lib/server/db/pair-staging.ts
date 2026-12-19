import { isDeepStrictEqual } from "node:util";
import { sql } from "drizzle-orm";
import { isFresh } from "../../shared/providers/inventory";
import { resultExpiresAt } from "../services/jobs/result-window";
import { capture } from "../services/queue/contracts/original-delivery";
import { chargeStagedSave, imageStagingLimit, roomForStagedSave } from "./gallery-staging";
import { currentCredential, type ImageJob } from "./image-job-store";
import type { Installation, InstallationTransaction } from "./installation";
import { sameDelivery } from "./job-delivery";
import { firstPairWork, uncommittedPairToken } from "./pair-completion";
import { pairListing } from "./pair-dispatch";
import { toapisCredentialPrefix } from "./toapis-credential";

type Position = 1 | 2;
export type PairReservation = {
	job: ImageJob;
	position: Position;
	generation: number;
};
export type PairWriter = PairReservation & {
	token: string;
	claimedAt: number;
	due: number;
	tries: number;
	rank: number;
	releaseWriter: () => void;
};
// The worker checks readable credentials and available slots. Position zero
// is an ordinary job, 1 needs a video slot and 2 an image slot.
export type CanSchedule = (job: ImageJob, position: 0 | Position) => boolean;
type Earlier = (
	tx: InstallationTransaction,
	id: string,
	position: 0 | Position,
	time: number,
	canSchedule: CanSchedule,
) => Promise<boolean>;

// First-completion work only. A sibling may have its own active writer.
// Every pending member must still own its original charge or empty rank.
async function candidate(
	tx: InstallationTransaction,
	id: string,
	position: Position,
	time: number,
	expected?: ImageJob,
	attempt: string | null = null,
	purpose: "retrieve" | "commit" = "retrieve",
) {
	const work = await firstPairWork(tx, id, time, purpose);
	if (
		!work?.members.some(
			(m) =>
				m.position === position &&
				!m.cleanup &&
				m.attempt === attempt &&
				m.due !== null &&
				m.due <= time,
		)
	)
		return;
	return pairAuthority(tx, work, time, purpose, expected);
}

type PairWork = NonNullable<Awaited<ReturnType<typeof firstPairWork>>>;

// Compare against this transaction's snapshot. The sibling may have made
// independent progress since a writer was issued.
function onlyWriterChanged(
	before: PairWork,
	after: PairWork,
	position: Position,
	token: string | null,
	claimedAt: number | null,
) {
	return (
		isDeepStrictEqual(before.job, after.job) &&
		isDeepStrictEqual(
			after.members,
			before.members.map((m) =>
				m.position === position
					? {
							...m,
							attempt: token,
							claimed_at: claimedAt,
							staging_token: token,
							bytes: token ? capture.bytes : 0,
						}
					: m,
			),
		)
	);
}

export async function pairAuthority(
	tx: InstallationTransaction,
	work: PairWork,
	time: number,
	purpose: "retrieve" | "commit",
	expected?: ImageJob,
) {
	const { job } = work;
	// Refresh can advance the shared clock after the last primary left the tracker.
	if (
		job.updated_at !== null &&
		(!Number.isSafeInteger(job.updated_at) || job.updated_at < 0 || time < job.updated_at)
	)
		return;
	const id = job.id;
	if (
		!(await tx.get(sql`SELECT 1 FROM image_job WHERE id=${id}
		${expected ? sql`AND ${sameDelivery(expected)}` : sql.empty()}
		AND ${currentCredential} AND EXISTS (SELECT 1 FROM provider_credential WHERE provider=image_job.provider
			AND instr(ciphertext,${toapisCredentialPrefix})=1)`))
	)
		return;
	const checkedAt = await pairListing(tx, job, time, purpose);
	if (checkedAt !== null) return { job, checkedAt, members: work.members };
}

// A cached primary belongs to the exact first-completion intent and its
// currently charged writer. Recheck both ranks even after admission.
export async function claimedPairWork(
	tx: InstallationTransaction,
	claim: PairWriter,
	time: number,
	purpose: "retrieve" | "commit" = "retrieve",
) {
	const { position, token, generation, claimedAt, due, rank, tries } = claim;
	const job = { ...claim.job };
	if (generation !== 1 || !token) return;
	const work = await candidate(tx, job.id, position, time, job, token, purpose);
	if (
		!work?.members.some(
			(m) =>
				m.position === position &&
				m.claimed_at === claimedAt &&
				m.due === due &&
				m.rank === rank &&
				m.tries === tries,
		)
	)
		return;
	return work;
}

export async function earlierPair(
	tx: InstallationTransaction,
	id: string,
	position: 0 | Position,
	time: number,
	canSchedule: CanSchedule,
) {
	const rows = await tx.all<{
		job_id: string;
		media_position: Position;
	}>(sql`SELECT job_id,media_position FROM gallery_staging
		WHERE media_position<>0 AND attempt IS NULL AND position<(SELECT position FROM gallery_staging
			WHERE job_id=${id} AND media_position=${position}) ORDER BY position`);
	for (const row of rows) {
		const ready = await candidate(tx, row.job_id, row.media_position, time);
		if (ready && canSchedule(ready.job, row.media_position)) return true;
	}
	return false;
}

export function pairStaging(
	installation: Installation,
	enabled: (() => boolean) | undefined,
	earlier: Earlier,
) {
	return {
		async claimPairStaged(
			reservation: PairReservation,
			options: {
				clock: () => number;
				limit: number;
				canSchedule: CanSchedule;
				reserveWriter: (token: string) => undefined | (() => void);
			},
		) {
			const { position, generation } = reservation;
			const job = { ...reservation.job };
			if (!enabled?.() || generation !== 1 || (position !== 1 && position !== 2)) return;
			const withdrawn = new Error("Pair reservation withdrawn");
			const refresh = new Error("An earlier Save is due");
			let release: (() => void) | undefined;
			try {
				return await installation.use((db) =>
					db.transaction(
						async (tx) => {
							const time = options.clock();
							if (!Number.isSafeInteger(time)) return;
							const ready = await candidate(tx, job.id, position, time, job);
							const target = ready?.members.find((m) => m.position === position);
							if (
								!ready ||
								!target ||
								target.rank === null ||
								target.due === null ||
								!options.canSchedule(ready.job, position)
							)
								return;
							if (await earlier(tx, job.id, position, time, options.canSchedule))
								return "refresh" as const;
							if (
								!(await roomForStagedSave(
									tx,
									job.id,
									capture.bytes,
									Math.min(options.limit, imageStagingLimit),
									position,
								))
							)
								return "capacity" as const;
							const token = crypto.randomUUID();
							if (
								!(await tx.get(sql`SELECT 1 WHERE ${uncommittedPairToken(token)}
									AND NOT EXISTS (SELECT 1 FROM gallery_pair_member WHERE attempt=${token})
									AND NOT EXISTS (SELECT 1 FROM gallery_staging WHERE attempt=${token})`)) ||
								!enabled()
							)
								return;
							release = options.reserveWriter(token);
							if (!release) return "capacity" as const;
							const member =
								await tx.get(sql`UPDATE gallery_pair_member SET attempt=${token},claimed_at=${time}
						WHERE job_id=${job.id} AND position=${position} AND generation=${generation} AND cause='completion'
									AND attempt IS NULL RETURNING position`);
							if (!member || !(await chargeStagedSave(tx, job.id, token, capture.bytes, position)))
								throw withdrawn;
							const charged = await candidate(tx, job.id, position, time, job, token);
							const end = options.clock();
							if (
								Number.isSafeInteger(end) &&
								// A slot may open within the same clock tick.
								end >= time &&
								(await earlier(tx, job.id, position, end, options.canSchedule))
							)
								throw refresh;
							if (
								!enabled() ||
								!Number.isSafeInteger(end) ||
								end < time ||
								!charged ||
								!onlyWriterChanged(ready, charged, position, token, time) ||
								!isFresh(charged.checkedAt, end) ||
								end >= (resultExpiresAt(ready.job) ?? 0)
							)
								throw withdrawn;
							// The caller owns the permit only after commit. It releases
							// the slot when the writer stops, before verification.
							return {
								job: ready.job,
								claimedAt: time,
								position,
								generation,
								token,
								due: target.due,
								rank: target.rank,
								tries: target.tries,
								releaseWriter: release,
							};
						},
						{ behavior: "immediate" },
					),
				);
			} catch (error) {
				release?.();
				if (error === refresh) return "refresh" as const;
				if (error !== withdrawn) throw error;
				return;
			}
		},
		// After a clean stop and file cleanup. Disabling new reservations must
		// not strand a writer. Never retire a committed capture through this path.
		async releasePairStaged({
			job: issued,
			claimedAt,
			position,
			generation,
			token,
			rank,
			due,
			tries,
		}: PairWriter) {
			if (!enabled || generation !== 1 || !token || !Number.isSafeInteger(claimedAt)) return false;
			const job = { ...issued };
			return installation.use((db) =>
				db.transaction(
					async (tx) => {
						const before = await firstPairWork(tx, job.id, Number.MAX_SAFE_INTEGER, "settle");
						if (!before) return false;
						const owned = sql`WHERE job_id=${job.id} AND position=${position} AND attempt=${token} AND claimed_at=${claimedAt}
							AND generation=${generation} AND cause='completion' AND due=${due} AND tries=${tries}
							AND ${uncommittedPairToken(token)}
							AND EXISTS (SELECT 1 FROM image_job WHERE ${sameDelivery(job)})
							AND NOT EXISTS (SELECT 1 FROM gallery_original WHERE job_id=${job.id} AND position=${position})
							AND EXISTS (SELECT 1 FROM gallery_staging WHERE job_id=${job.id} AND media_position=${position} AND position=${rank} AND bytes=${capture.bytes} AND attempt=${token})`;
						if (!(await tx.get(sql`SELECT 1 FROM gallery_pair_member ${owned}`))) return false;
						const row = await tx.get(sql`UPDATE gallery_pair_member SET attempt=NULL,claimed_at=NULL
							${owned} RETURNING position`);
						if (
							!row ||
							!(await tx.get(sql`UPDATE gallery_staging SET attempt=NULL,bytes=0
							WHERE job_id=${job.id} AND media_position=${position} AND attempt=${token} RETURNING position`))
						)
							throw Error("Pair charge was not released");
						const after = await firstPairWork(tx, job.id, Number.MAX_SAFE_INTEGER, "settle");
						if (!after || !onlyWriterChanged(before, after, position, null, null))
							throw Error("Pair charge was not released");
						return true;
					},
					{ behavior: "immediate" },
				),
			);
		},
	};
}
