import { sql } from "drizzle-orm";
import { sentAttemptLimit } from "../../shared/activity/activity";
import type { ProviderId } from "../../shared/providers/connections";
import {
	isExtensionClaim,
	pendingExtension,
	sealExtensionReceipt,
} from "../services/queue/contracts/seedance-extension";
import { sharedClosed } from "../services/queue/contracts/shared-video-binding";
import {
	type CopyKey,
	draftAssignments,
	settleStoppedWallet,
	stopDraftMember,
} from "./draft-batch";
import { extensionWorkEnabled } from "./extension-trial";
import type { FileStop } from "./file-attempt";
import { markUncertainOverlap, markWalletOverlap } from "./image-batch-store";
import type { ImageJob } from "./image-job-store";
import type { InstallationTransaction as Tx } from "./installation";
import { undoPoyoUploadStart } from "./poyo-upload-window";
import { recordUploadHold } from "./provider-gate";
import { availableReviewSignerIn } from "./review-signature";
import { originalWorkEnabled } from "./set-retry";

/** The bounded uncertainty window shared with standalone uploads. */
export const uncertainSpanMs = 10 * 60_000;

const identity = ({ batch, file, copy }: CopyKey) =>
	sql`batch_id=${batch} AND file=${file} AND copy=${copy}`;
const held = (owner: string, key: CopyKey) => sql`${identity(key)} AND EXISTS(
	SELECT 1 FROM draft_member WHERE job_id=draft_copy.granted_to AND owner=${owner} AND live=1)`;

// Start with the at-most-20 live claims, never the copy's full history.
// The caller stops ineligible members in this transaction before selection.
export function draftAuthorizer(tx: Pick<Tx, "get">, owner: string, key: CopyKey) {
	return tx.get<
		Pick<ImageJob, "id" | "operation" | "binding" | "contract">
	>(sql`SELECT image_job.id,image_job.operation,image_job.binding,image_job.contract FROM draft_member m INDEXED BY draft_live
		CROSS JOIN draft_slot s CROSS JOIN image_job
		WHERE m.live=1 AND m.owner=${owner} AND m.batch_id=${key.batch} AND m.handoff_at IS NULL
		AND s.batch_id=m.batch_id AND s.member=m.position AND s.position=${key.file}
		AND s.file=s.position AND s.copy=${key.copy} AND s.authorized=1
		AND image_job.id=m.job_id AND image_job.state='submitting' AND image_job.task_id IS NULL AND image_job.file_owner=${owner}
		AND ${originalWorkEnabled}
		ORDER BY m.position LIMIT 1`);
}

// The first grant starts dispatch. A member without one starts at model handoff.
async function beginDispatch(tx: Tx, job: string, now: number) {
	const opened = await tx.get<{ wallet_open: number }>(sql`UPDATE image_job
		SET dispatch_started_at=${now},wallet_open=(provider='poyo')
		WHERE id=${job} AND dispatch_started_at IS NULL RETURNING wallet_open`);
	if (opened?.wallet_open) await markWalletOverlap(tx, now);
}

/** Low-level grant. Use reconcileDraftDispatch for live credential, receipt and cancellation checks. */
export async function grantDraftCopy(
	tx: Tx,
	owner: string,
	key: CopyKey,
	now: number,
	registered?: (job: string) => boolean,
	extensionTrial = false,
) {
	const eligible = await draftAuthorizer(tx, owner, key);
	if (!eligible || (registered && !registered(eligible.id))) return;
	const job = eligible.id;
	if (isExtensionClaim(eligible)) {
		const slots = await draftAssignments(tx, job);
		if (!(await permitsFileHandoff(tx, job, slots.length, extensionTrial))) return;
	}
	const won =
		await tx.get(sql`UPDATE draft_copy SET granted_to=${job},granted_at=${now},outcome='granted'
		WHERE ${identity(key)} AND outcome='reserved' RETURNING file`);
	if (!won) return;
	await beginDispatch(tx, job, now);
	await tx.run(sql`UPDATE image_job SET file_phase='claimed',
		updated_at=${now},phase_changed_at=${now} WHERE id=${job}`);
	return job;
}

export async function cancelDraftCopy(tx: Tx, owner: string, key: CopyKey, now: number) {
	if (await draftAuthorizer(tx, owner, key)) return false;
	return !!(await tx.get(sql`UPDATE draft_copy SET outcome='cancelled',settled_at=${now}
		WHERE ${identity(key)} AND outcome='reserved'
		AND EXISTS(SELECT 1 FROM draft_member WHERE job_id=draft_copy.reserved_by AND owner=${owner})
		RETURNING file`));
}

export async function retireDraftCopy(
	tx: Tx,
	owner: string,
	key: CopyKey,
	reason: "expired" | "unreadable",
) {
	return !!(await tx.get(sql`UPDATE draft_copy SET retired=${reason}
		WHERE ${identity(key)} AND outcome='stored' AND (retired IS NULL OR retired='first-use')
		AND EXISTS(SELECT 1 FROM draft_member WHERE job_id=draft_copy.granted_to AND owner=${owner})
		RETURNING file`));
}

/** A waiting member still needs the reviewed credential revision. An upload
 * initiator already holds its captured key, even if Settings has changed. */
export async function draftHandoffState(tx: Pick<Tx, "get" | "all">, owner: string, job: string) {
	const member = await tx.get<{
		provider: ProviderId;
		revision: number;
		model: string;
		operation: string | null;
		binding: string;
		contract: string | null;
		business_id: string | null;
		file_references: number;
		key_changed: number;
	}>(sql`SELECT j.provider,j.revision,j.model,j.operation,j.binding,j.contract,j.business_id,j.file_references,
		(j.file_phase='waiting' AND NOT EXISTS(SELECT 1 FROM provider_credential p
			WHERE p.provider=j.provider AND p.revision=j.revision AND p.ciphertext IS NOT NULL)) AS key_changed
		FROM draft_member m JOIN image_job j ON j.id=m.job_id
		WHERE m.job_id=${job} AND m.owner=${owner} AND m.live=1 AND m.handoff_at IS NULL
		AND j.state='submitting' AND j.task_id IS NULL AND j.file_owner=${owner}
		AND j.file_phase IN ('waiting','claimed','uploading','uploaded')`);
	if (!member) return;
	const slots = await draftAssignments(tx, job);
	if (slots.length && slots.every((s) => s.outcome === "stored")) return { ...member, slots };
}

/** All assigned copies have settled. A proven pre-transport refusal withdraws
 * the handoff marker and stops the member in the same transaction. */
export async function stopDraftHandoff(
	tx: Tx,
	owner: string,
	job: string,
	now: number,
	stop: { reason: FileStop; slot?: number; other?: number; until?: number },
	undo?: { at: number; extensionContract: string | null },
) {
	if (undo) {
		const undone = await tx.get(sql`UPDATE draft_member SET handoff_at=NULL
			WHERE job_id=${job} AND owner=${owner} AND live=1 AND handoff_at=${undo.at}
			AND EXISTS(SELECT 1 FROM image_job WHERE id=${job} AND file_owner=${owner}
				AND file_phase='editing' AND state='submitting' AND task_id IS NULL)
			RETURNING job_id`);
		if (!undone) throw new Error("Draft handoff changed.");
	}
	if (!(await stopDraftMember(tx, owner, job, stop.reason, now))) {
		if (undo) throw new Error("Draft handoff changed.");
		return false;
	}
	await tx.run(sql`UPDATE image_job SET file_stop_slot=${stop.slot ?? null},
		${undo?.extensionContract ? sql`contract=${undo.extensionContract},` : sql.empty()}
		file_other_slot=${stop.other ?? null},retry_at=${stop.until ?? null} WHERE id=${job}`);
	return true;
}

/** Only a draft with one assigned copy can send an extension. Verify the sealed
 * claim in the marking transaction. The uploader keeps its captured model key. */
export async function permitsFileHandoff(
	tx: Pick<Tx, "get">,
	id: string,
	draftSlots: number,
	extensionTrial = false,
) {
	return !!(await fileHandoff(tx, id, draftSlots, extensionTrial, "grant"));
}

async function fileHandoff(
	tx: Pick<Tx, "get">,
	id: string,
	draftSlots: number,
	extensionTrial: boolean,
	step: "grant" | { receiptURL?: string },
) {
	const row = await tx.get<ImageJob>(sql`SELECT * FROM image_job WHERE id=${id}`);
	if (!row || sharedClosed(row)) return;
	if (!isExtensionClaim(row)) return sql.empty();
	if (!extensionTrial || draftSlots !== 1) return;
	const sign = await availableReviewSignerIn(tx);
	if (!sign) return;
	if (step === "grant") return pendingExtension(sign, row) ? sql.empty() : undefined;
	const contract = step.receiptURL && sealExtensionReceipt(sign, row, step.receiptURL);
	if (contract) return sql`contract=${contract},`;
}

/** The live dispatcher checks gate, captured key and in-memory receipts in the same boundary. */
export async function startDraftHandoff(
	tx: Tx,
	owner: string,
	job: string,
	now: number,
	before?: { balance: string; at: number },
	extensionTrial = false,
	receiptURL?: string,
) {
	const slots = await draftAssignments(tx, job);
	if (
		slots.some(
			(s) =>
				s.outcome !== "stored" ||
				(s.expires_at !== null && s.expires_at <= now) ||
				(s.retired !== null && !(s.retired === "first-use" && s.granted_to === job)),
		)
	)
		return false;
	const contract = await fileHandoff(tx, job, slots.length, extensionTrial, { receiptURL });
	if (!contract) return false;
	const marked = await tx.get(sql`UPDATE draft_member SET handoff_at=${now}
		WHERE job_id=${job} AND owner=${owner} AND live=1 AND handoff_at IS NULL
		AND EXISTS(SELECT 1 FROM image_job WHERE id=${job} AND state='submitting' AND task_id IS NULL
			AND ${slots.length ? sql`file_owner=${owner} AND file_phase IN ('waiting','claimed','uploading','uploaded')` : sql`file_phase IS NULL`})
		RETURNING job_id`);
	if (!marked) return false;
	await beginDispatch(tx, job, now);
	if (before)
		await tx.run(sql`UPDATE image_job SET wallet_before=${before.balance},wallet_before_at=${before.at}
		WHERE id=${job} AND wallet_open=1 AND wallet_before_at IS NULL`);
	await tx.run(sql`UPDATE image_job SET
		${contract}
		updated_at=${now},phase_changed_at=${now},file_phase=${slots.length ? "editing" : null} WHERE id=${job}`);
	return true;
}

// Only starting or retrying needs permission. An interrupted attempt can always settle.
function canAttempt(owner: string, key: CopyKey, extensionTrial: boolean) {
	return sql`${held(owner, key)} AND outcome IN ('granted','retrying')
		AND EXISTS(SELECT 1 FROM image_job WHERE id=draft_copy.granted_to AND ${originalWorkEnabled} AND ${extensionWorkEnabled(extensionTrial)})`;
}

// The attempt sequence never rolls back on a proven-unsent correction. A late
// outcome cannot settle a new attempt, even under a frozen or stepped clock.
export type Attempt = CopyKey & { sequence: number; start: number };
export async function startDraftUpload(
	tx: Tx,
	owner: string,
	key: CopyKey,
	now: number,
	firstTryAt = now,
	retry?: boolean,
	extensionTrial = false,
): Promise<Attempt | undefined> {
	// Pinning and retry delays may have outlived the grant's signed claim.
	if (extensionTrial) {
		const grant = await tx.get<ImageJob & { handoff_at: number | null }>(sql`
			SELECT j.*,m.handoff_at FROM draft_member m JOIN image_job j ON j.id=m.job_id
			WHERE m.job_id=(SELECT granted_to FROM draft_copy WHERE ${identity(key)})`);
		if (!grant) return;
		if (isExtensionClaim(grant)) {
			const sign = await availableReviewSignerIn(tx);
			if (
				!sign ||
				grant.handoff_at !== null ||
				grant.file_owner !== owner ||
				grant.file_phase !== "claimed" ||
				!pendingExtension(sign, grant)
			)
				return;
		}
	}
	const started = await tx.get<{ sequence: number }>(sql`UPDATE draft_copy SET outcome='uploading',
		first_try_at=COALESCE(first_try_at,${firstTryAt}),retries_used=retries_used+${retry === undefined ? sql`(sequence>0)` : Number(retry)},
		attempts=attempts+1,sequence=sequence+1,attempt_start=${now}
		WHERE ${canAttempt(owner, key, extensionTrial)}
		AND retries_used<${sentAttemptLimit - 1} AND attempts<${sentAttemptLimit}
		RETURNING sequence`);
	if (started) return { ...key, sequence: started.sequence, start: now };
}

/** DNS backoff before the send boundary. The dispatcher applies the free-unsent time rule. */
export async function draftBackoff(
	tx: Tx,
	owner: string,
	key: CopyKey,
	firstTryAt: number,
	chargeUnsent = false,
	extensionTrial = false,
) {
	return !!(await tx.get(sql`UPDATE draft_copy SET outcome='retrying',first_try_at=COALESCE(first_try_at,${firstTryAt}),
		retries_used=retries_used+${Number(chargeUnsent)}*(sequence>0),sequence=sequence+1
		WHERE ${canAttempt(owner, key, extensionTrial)}
		AND retries_used<${sentAttemptLimit - 1} RETURNING file`));
}

/** A terminal stop between attempts, including interruption during backoff. */
export async function stopDraftUpload(tx: Tx, owner: string, key: CopyKey, now: number) {
	const stopped = await tx.get<{
		granted_to: string;
	}>(sql`UPDATE draft_copy SET settled_at=${now},outcome=CASE WHEN uncertain>0 THEN 'unknown' ELSE 'unsent' END
		WHERE ${held(owner, key)} AND outcome IN ('granted','retrying') RETURNING granted_to`);
	if (stopped) await settleStoppedWallet(tx, stopped.granted_to, now);
	return !!stopped;
}

type AttemptEnd = "retry" | "unknown" | "unsent" | "stored" | "first-use" | "unusable" | "rejected";
/** 'unsent' withdraws a proven-unsent marker. Use stopDraftUpload if no retry follows. */
export async function endDraftUpload(
	tx: Tx,
	owner: string,
	attempt: Attempt,
	end: AttemptEnd,
	now: number,
	{
		windowStart,
		expiresAt,
		chargeUnsent = false,
	}: { windowStart?: number | null; expiresAt?: number | null; chargeUnsent?: boolean } = {},
) {
	const uncertain = end === "retry" || end === "unknown";
	const outcome =
		end === "retry"
			? sql`CASE WHEN retries_used<${sentAttemptLimit - 1} THEN 'retrying' ELSE 'unknown' END`
			: sql`${end === "unsent" ? "retrying" : end === "first-use" ? "stored" : end}`;
	const changed = await tx.get<{
		granted_to: string;
		settled_at: number | null;
	}>(sql`UPDATE draft_copy SET outcome=${outcome},attempt_start=NULL,
		settled_at=CASE WHEN (${outcome})='retrying' THEN NULL ELSE ${now} END,
		expires_at=${expiresAt ?? null},
		retries_used=retries_used-${Number(end === "unsent" && !chargeUnsent && attempt.sequence > 1)},
		retired=${end === "first-use" ? "first-use" : null},
		attempts=attempts-${Number(end === "unsent")}
		${
			uncertain
				? sql`,uncertain=uncertain+1,
			uncertain_from=MIN(COALESCE(uncertain_from,attempt_start),attempt_start,${now}),
			uncertain_until=MAX(COALESCE(uncertain_until,0),${now + uncertainSpanMs})`
				: sql.empty()
		}
		WHERE ${held(owner, attempt)} AND outcome='uploading' AND sequence=${attempt.sequence}
		AND attempt_start=${attempt.start} RETURNING granted_to,settled_at`);
	if (changed && uncertain) await markUncertainOverlap(tx, changed.granted_to, now);
	if (changed && changed.settled_at !== null)
		await settleStoppedWallet(tx, changed.granted_to, now);
	if (changed && end === "unsent" && windowStart != null)
		await undoPoyoUploadStart(tx, windowStart, attempt.start);
	return !!changed;
}

// A failed gate write must not roll back a confirmed upload or lose a provider
// deadline. Use the existing durable hold marker on the grant owner. Only
// restoreHolds clears it, even when the member has already left the batch.
export async function settleDraftHold(
	tx: Tx,
	grant: { provider: ProviderId; job: string },
	until: number,
) {
	try {
		await recordUploadHold(tx, grant.provider, until);
	} catch {
		await tx.run(
			sql`UPDATE image_job SET file_dispatch_place=1, retry_at=${until} WHERE id=${grant.job}`,
		);
	}
}

/** Resolve the initiator from the fenced marker, never from a later member. */
export function draftUploadOwner(tx: Tx, owner: string, marker: Attempt) {
	return tx.get<{
		job: string;
		provider: ProviderId;
	}>(sql`
		SELECT c.granted_to AS job, j.provider FROM draft_copy c
		JOIN draft_member m ON m.job_id=c.granted_to
		JOIN image_job j ON j.id=m.job_id
		WHERE c.batch_id=${marker.batch} AND c.file=${marker.file} AND c.copy=${marker.copy}
		AND c.outcome='uploading' AND c.sequence=${marker.sequence} AND c.attempt_start=${marker.start}
		AND m.owner=${owner} AND m.live=1`);
}
