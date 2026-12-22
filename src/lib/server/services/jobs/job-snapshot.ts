import { sql } from "drizzle-orm";
import {
	isOpenProTrial,
	jobActionsClosed,
	jobStatusClosed,
	wanStatus,
} from "../../db/extension-trial";
import { type FileSlotRow, readFileSlots } from "../../db/file-attempt";
import { waitingUploadCounts } from "../../db/file-line-position";
import { ordinaryGallery } from "../../db/gallery-ownership";
import { readJobHistory } from "../../db/image-batch-store";
import {
	currentCredential,
	hasModelHandoff,
	type ImageJob,
	type JobCredentialScope,
	jobCredentialState,
} from "../../db/image-job-store";
import type { InstallationTransaction, StudioDatabase } from "../../db/installation";
import { verifyingJob } from "../../db/job-overview";
import { isolatedPairRead } from "../../db/pair-removal-receipt";
import { manualPairReadAt, type PairLookups, pairDetailAccess } from "../../db/pair-status";
import { availableReviewSignerIn } from "../../db/review-signature";
import { previewRevisionSql } from "../../db/save-intent";
import { requiresSaveInputProof, videoInputGuard } from "../queue/contracts/poyo-input";
import { isExtensionClaim } from "../queue/contracts/seedance-extension";
import { pairBindingPrefix, sharedClosed } from "../queue/contracts/shared-video-binding";
import { isSharedOriginal } from "../queue/review-signature";
import type { PairGuidance } from "./pair-guidance";
import { savedSets } from "./set-summary";
import { isActive } from "./state";
import { type GalleryState, summarizeJob } from "./summary";

export type Snapshot = {
	jobs: ImageJob[];
	slots: FileSlotRow[];
	ahead?: ReadonlyMap<string, number>;
};
export type Readable = (job: JobCredentialScope) => boolean;
export type PairPolling = {
	now: () => number;
	readable: (job: ImageJob, db: Pick<StudioDatabase, "get">) => Promise<boolean>;
	state: (id: string, now: number) => "checking" | number | null;
};
type PairHistory = { enabled: () => boolean; detail?: true; polling?: PairPolling };

function timedPair(job: ImageJob) {
	return job.task_id && isSharedOriginal(job.id) && job.binding?.startsWith(pairBindingPrefix);
}

export async function pairDetail(
	db: Pick<StudioDatabase, "all" | "get">,
	job: ImageJob,
	readable: Readable,
	now: number,
	polling: PairPolling,
	shared?: PairLookups,
): Promise<PairGuidance> {
	const access = await pairDetailAccess(db, job, now, shared);
	if (access === undefined) return { kind: "hidden" };
	try {
		if (!readable(job) || !(await polling.readable(job, db))) return { kind: "key" };
	} catch {
		return { kind: "blocked" };
	}
	if (!access) return { kind: "listing" };
	if (!Number.isSafeInteger(access.gate) || access.gate < 0 || access.gate > 8.64e15)
		return { kind: "blocked" };
	// The key lookup can outlast a deadline. After a clock rollback a wake discards itself.
	const at = polling.now();
	const valid = Number.isSafeInteger(at) && at >= now;
	return {
		kind: "ready",
		...access,
		at: valid ? at : now,
		timer: valid ? polling.state(job.id, at) : null,
	};
}

export async function selectedJobs(
	tx: Pick<InstallationTransaction, "all" | "get">,
	ids: string[],
	readable: Readable,
	now: number,
	extensionTrial = false,
	pairs?: PairHistory,
) {
	if (!ids.length) return [];
	const jobs = await readJobHistory(tx, ids);
	return summarizeSnapshot(
		tx,
		{
			jobs,
			slots: await readFileSlots(tx, jobs),
			ahead: jobs.some((j) => j.file_phase === "waiting")
				? await waitingUploadCounts(tx)
				: undefined,
		},
		readable,
		now,
		extensionTrial,
		pairs,
	);
}

/** Limit Gallery lookup to this page, with the same set revision and layer
 * counts as single-job history. A publication cannot change between reads. */
export async function summarizeSnapshot(
	db: Pick<StudioDatabase, "all" | "get">,
	{ jobs: rows, slots: slotRows, ahead }: Snapshot,
	readable: Readable,
	now: number,
	extensionTrial: boolean,
	pairs?: PairHistory,
) {
	if (!rows.length) return [];
	const ids = rows.map((job) => job.id);

	const needsProof = (job: ImageJob) =>
		job.task_id !== null && hasModelHandoff(job) && requiresSaveInputProof(job);
	const sign = rows.some(needsProof) ? await availableReviewSignerIn(db) : undefined;
	const credential = rows.some((job) => job.save_due !== null && job.save_outcome)
		? (await jobCredentialState(db, readable)).credential
		: currentCredential;
	const selectedId = sql`CAST(selected.value AS TEXT)`;
	const entries = await db.all<{
		job_id: string;
		state: GalleryState;
		preview: string | null;
		delivered: number | null;
	}>(sql`
 SELECT ${selectedId} AS job_id,CASE WHEN (state IS NULL OR (state='unavailable' AND set_attempt IS NOT NULL))
 AND EXISTS(SELECT 1 FROM image_job WHERE image_job.id=${selectedId} AND ${verifyingJob(now, credential)}) THEN 'verifying'
 WHEN state='unavailable' AND (set_attempt IS NOT NULL OR EXISTS (SELECT 1 FROM gallery_positioned p WHERE p.job_id=gallery_image.job_id))
 THEN 'unavailable-set' ELSE state END AS state,
 CASE WHEN state='unavailable' THEN (${previewRevisionSql}) END AS preview,
 (SELECT p.delivered FROM gallery_positioned p WHERE p.job_id=gallery_image.job_id) AS delivered
 FROM json_each(${JSON.stringify(ids)}) AS selected LEFT JOIN gallery_image ON gallery_image.job_id=${selectedId}
 WHERE ${ordinaryGallery(selectedId)}`);
	const gallery = new Map(entries.map((row) => [row.job_id, row]));
	// A foreign marker can close Gallery without closing independent Wan
	// status reads. Surviving members and paired staging block those reads.
	const disputedWan = rows
		.filter((job) => !gallery.has(job.id) && job.model === "wan2.6")
		.map((job) => job.id);
	const independent = new Set(
		disputedWan.length
			? (
					await db.all<{ id: string }>(sql`SELECT id FROM image_job
 WHERE id IN (SELECT value FROM json_each(${JSON.stringify(disputedWan)})) AND ${wanStatus}`)
				).map((row) => row.id)
			: [],
	);
	const sets = await savedSets(db, ids);
	const slots = Map.groupBy(slotRows, (slot) => slot.job_id);
	// Only authenticate removal receipts for selected paired jobs. A disputed
	// receipt must not label a sibling, even when both share one history page.
	const removed = new Set<string>();
	if (pairs?.enabled()) {
		for (const job of rows)
			if (
				job.save_hold === "removed" &&
				job.binding?.startsWith(pairBindingPrefix) &&
				(await isolatedPairRead(db, job.id))
			)
				removed.add(job.id);
	}
	// A one-row overview still cannot offer a manual status read.
	const single = pairs?.detail && rows.length === 1 ? rows[0] : undefined;
	const pair = single?.task_id && single.binding?.startsWith(pairBindingPrefix) && pairs?.enabled();
	const detail =
		pair && pairs?.polling && isActive(single) && timedPair(single)
			? await pairDetail(db, single, readable, now, pairs.polling)
			: undefined;
	const pairRefreshAt =
		!detail && pair && readable(single) ? await manualPairReadAt(db, single, now) : undefined;
	return rows.map((job) => {
		const set = sets.get(job.id);
		const entry = gallery.get(job.id);
		const trialClosed = !extensionTrial && isExtensionClaim(job);
		const openProTrial = isOpenProTrial(job);
		const statusClosed =
			(jobStatusClosed(job, extensionTrial) && !openProTrial) ||
			(!entry && !independent.has(job.id));
		const closed = trialClosed || sharedClosed(job);
		const state = entry?.state ?? null;
		// Do not reconstruct a disputed set or Save action from the job's
		// fallback report. The pair detail authenticates its own files.
		const summary = summarizeJob(
			entry || (removed.has(job.id) && pairs?.enabled())
				? job
				: { ...job, save_hold: null, save_due: null, save_attempt: null, save_outcome: null },
			readable(job),
			now,
			closed && state === "verifying" ? "unavailable" : state,
			slots.get(job.id)?.map(({ job_id: _, ...slot }) => slot),
			set?.summary,
			set?.revision,
			entry?.delivered == null ? undefined : entry.delivered - 1,
			{
				statusClosed,
				refreshClosed: openProTrial,
				extensionClosed: jobActionsClosed(job, extensionTrial),
				inputUnverified: needsProof(job) && !videoInputGuard(job, sign)?.distinctOutput,
				pairRefreshAt: pair && pairs?.enabled() ? (pairRefreshAt ?? null) : undefined,
				pairGuidance:
					pairs?.polling && pairs.enabled() && timedPair(job) && (isActive(job) || !pairs.detail)
						? (detail ?? { kind: "overview" })
						: undefined,
			},
		);
		if (!closed && entry?.preview) {
			summary.retryPreview = true;
			summary.previewRevision = entry.preview;
		}
		const position = ahead?.get(job.id);
		if (!trialClosed && position !== undefined) summary.ahead = position;
		return summary;
	});
}
