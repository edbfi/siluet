import { sql } from "drizzle-orm";
import type { MemberReason, SetSummary } from "../../shared/gallery/image-set";
import type { Classification } from "./gallery-original";
import { currentCredential, type ImageJob, unpausedSql } from "./image-job-store";
import type { Installation, InstallationTransaction } from "./installation";
import { sameDelivery } from "./job-delivery";
import {
	expiredSave,
	liveLinks,
	originalSet,
	originalWorkEnabled,
	pairMarkerPresent,
} from "./set-retry";

/** Link-free work left after transfer. A captured position supersedes its provisional gap. */
export type SetWork = {
	captureSet: string;
	reasons: MemberReason[];
	missing?: string;
	disk?: boolean;
	stop?: boolean;
	interrupted?: boolean;
	/** On recovery, only these positions had a fresh transfer attempt. */
	attempted?: number[];
};
const diskOutcome = JSON.stringify({ reason: "disk" });
const ordinaryDelivery = (job: ImageJob) => sql`${sameDelivery(job)} AND ${originalWorkEnabled}`;
const current = (job: ImageJob) =>
	sql`${ordinaryDelivery(job)} AND state='completed' AND save_attempt IS NULL AND save_hold IS NULL AND save_outcome=${job.save_outcome}`;

/** Publication and retirement of the exact work marker share a transaction. An
 * existing manifest may only be changed under the current credential. */
export async function finishSetCapture(
	tx: InstallationTransaction,
	job: ImageJob,
	now: number,
	work: SetWork,
) {
	const mayReplace = work.missing
		? sql`AND ${currentCredential} AND ${liveLinks(now)}`
		: sql`AND (${currentCredential} OR NOT EXISTS (SELECT 1 FROM gallery_image g WHERE g.job_id=image_job.id))`;
	return Boolean(
		await tx.get(
			sql`UPDATE image_job SET save_outcome=${work.disk ? diskOutcome : null}, save_tries=0, save_due=NULL, phase_changed_at=${now} WHERE ${current(job)} ${mayReplace} RETURNING id`,
		),
	);
}

// A size pause blocks automatic reads but Refresh can still resume this intent.
const canAwaitRetry = (now: number, credential = currentCredential) =>
	sql`${credential} AND NOT ${expiredSave(now)}
		AND (${unpausedSql} OR image_job.pause_reason='status-size')`;

export const localSetWork = (now: number, credential = currentCredential) =>
	sql`json_type(image_job.save_outcome,'$.captureSet') IS 'text' AND (image_job.save_due IS NULL OR NOT (${canAwaitRetry(now, credential)}))`;

export function setCaptureStore({ use }: Installation) {
	return {
		// Before the first body, persist the exact delivery shape with no addresses.
		// Recovery can classify committed positions even after a crash between files.
		// The status read or wait for this write can outlast the reviewed set's links.
		begin: (job: ImageJob, work: SetWork, clock: () => number) =>
			use((db) =>
				db.get(sql`UPDATE image_job SET save_outcome=${JSON.stringify(work)}, save_due=NULL
					WHERE ${ordinaryDelivery(job)} AND save_attempt=${work.captureSet} AND save_hold IS NULL
					AND ${currentCredential} AND (NOT ${originalSet} OR ${liveLinks(clock())}) RETURNING id`),
			),
		// A previously intact file can disappear after admission. Never begin a
		// body unless the current charge also covers every pending replacement.
		authorized: (id: string, token: string, transferBytes: number) =>
			use((db) =>
				db.get(sql`SELECT 1 FROM image_job WHERE id=${id} AND state='completed' AND ${originalWorkEnabled}
					AND save_attempt=${token} AND save_hold IS NULL AND ${currentCredential}
					AND EXISTS (SELECT 1 FROM gallery_staging WHERE job_id=${id} AND media_position=0 AND attempt=${token}
						AND bytes >= ${transferBytes} + (SELECT COALESCE(SUM(size),0) FROM gallery_original
							WHERE job_id=${id} AND candidate=1))`),
			),
		release: (job: ImageJob, work: SetWork) =>
			use((db) =>
				db.run(sql`UPDATE image_job SET save_attempt=NULL,save_claimed_at=NULL,
					save_outcome=CASE WHEN ${ordinaryDelivery(job)} THEN ${JSON.stringify(work)} ELSE save_outcome END
					WHERE id=${job.id} AND NOT ${pairMarkerPresent} AND save_attempt=${work.captureSet} AND save_hold IS NULL`),
			),
		// If a retry cannot begin, hand the prior positions back to local verification.
		stop: (job: ImageJob, token: string, reason: "stop" | "disk" = "stop") =>
			use((db) =>
				db.get(sql`UPDATE image_job SET save_due=NULL, save_attempt=NULL,save_claimed_at=NULL,
					save_outcome=json_set(save_outcome,${`$.${reason}`},json('true'))
					WHERE ${ordinaryDelivery(job)} AND save_attempt=${token} AND save_hold IS NULL AND json_type(save_outcome,'$.captureSet')='text' RETURNING id`),
			),
		// An unsupported claim keeps committed originals and any previous saved manifest.
		refuse: (job: ImageJob, now: number) =>
			use((db) =>
				db.run(sql`UPDATE image_job SET save_due=NULL,save_outcome=NULL,phase_changed_at=${now},
					save_hold=CASE WHEN json_type(save_outcome,'$.missing') IS NULL THEN 'unsupported' END
					WHERE ${current(job)}`),
			),
		// Decryption is checked outside the database, and only for deferred work.
		async pending(now: number, canRead: (job: ImageJob) => boolean | Promise<boolean>) {
			const jobs = await use((db) =>
				db.all<ImageJob & { local: number }>(sql`SELECT image_job.*, ${localSetWork(now)} AS local
					FROM image_job WHERE state='completed' AND ${originalWorkEnabled} AND save_attempt IS NULL AND save_hold IS NULL
					AND json_type(save_outcome,'$.captureSet') IS 'text' ORDER BY created_at,id`),
			);
			const ready: ImageJob[] = [];
			for (const job of jobs) if (job.local || !(await canRead(job))) ready.push(job);
			return ready;
		},
		/** A recheck may refuse only the current primary of this exact work marker. */
		rejectVerified(
			job: ImageJob,
			file: { revision: string; file_identity: string },
			refusal: Exclude<Classification, { classification: "verified" }>,
			unchanged: () => Promise<boolean>,
		) {
			return use((db) =>
				db.transaction(
					async (tx) => {
						if (!(await unchanged())) return false;
						return Boolean(
							await tx.get(sql`UPDATE gallery_original
								SET classification=${refusal.classification},reason=${refusal.reason}
								WHERE revision=${file.revision} AND file_identity=${file.file_identity} AND available=1
									AND candidate=0 AND classification='verified'
									AND job_id IN (SELECT id FROM image_job WHERE ${current(job)}) RETURNING revision`),
						);
					},
					{ behavior: "immediate" },
				),
			);
		},
		defer: (job: ImageJob, now: number, due: number, tries: number) =>
			use((db) =>
				db.get(sql`UPDATE image_job SET save_tries=${tries},save_due=${due}
					WHERE ${current(job)} AND ${canAwaitRetry(now)} RETURNING id`),
			),
		// A no-preview set retains the same per-position report Jobs already reads.
		end(
			job: ImageJob,
			now: number,
			{
				summary,
				disk,
				unsupported,
				skipTry,
			}: { summary?: SetSummary; disk?: boolean; unsupported?: boolean; skipTry?: boolean } = {},
		) {
			const outcome = summary
				? JSON.stringify({ ...summary, ...(disk && { reason: "disk" }) })
				: disk
					? diskOutcome
					: null;
			const hold = unsupported ? "unsupported" : summary ? "failed" : null;
			const tries = unsupported ? 0 : job.save_tries + (summary && !disk && !skipTry ? 1 : 0);
			return use((db) =>
				db.run(sql`UPDATE image_job SET save_due=NULL,save_outcome=${outcome},
					save_hold=${hold},save_tries=${tries},
					phase_changed_at=CASE WHEN ${hold} IS NULL THEN phase_changed_at ELSE ${now} END WHERE ${current(job)}`),
			);
		},
	};
}
