import { isDeepStrictEqual } from "node:util";
import { sql } from "drizzle-orm";
import { fileDispatchLimit } from "../../shared/activity/activity";
import { validPairClaim } from "../services/queue/contracts/happywan-pair-claim";
import {
	authenticExtensionMember,
	isExtensionClaim,
} from "../services/queue/contracts/seedance-extension";
import { pairBindingPrefix, sharedVersion } from "../services/queue/contracts/shared-video-binding";
import { validSharedClaim } from "../services/queue/contracts/shared-video-claim";
import { authenticProductionClaim } from "../services/queue/contracts/single-claim";
import { isProductionOriginal, isSharedOriginal } from "../services/queue/review-signature";
import type { FileStop, SlotOutcome, StopFileJob } from "./file-attempt";
import { type FileOperation, validFilePositions } from "./file-positions";
import type { ImageJob } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import { availableReviewSignerIn, reviewSignerIn } from "./review-signature";

type Reader = Pick<InstallationTransaction, "all" | "get">;
export type CopyKey = { batch: string; file: number; copy: number };
type Retirement = "expired" | "first-use" | "unreadable";
type Replacement = Retirement | "failed" | "cancelled";
export type DraftSlot = {
	position: number;
	/** First compatible local slot, including URL gaps. */
	file: number;
	copy: number;
	/** Signed permission, fixed even if the transfer has already finished. */
	transfer: "first" | Replacement | null;
};
export type DraftCopy = {
	batch_id: string;
	file: number;
	copy: number;
	reserved_by: string;
	replacement: Replacement | null;
	granted_to: string | null;
	granted_at: number | null;
	outcome: SlotOutcome | "reserved" | "cancelled" | "granted";
	retired: Retirement | null;
	first_try_at: number | null;
	settled_at: number | null;
	expires_at: number | null;
	retries_used: number;
	sequence: number;
	attempt_start: number | null;
	attempts: number;
	uncertain: number;
	uncertain_from: number | null;
	uncertain_until: number | null;
};
type Member = { job_id: string; position: number };
type Use = { authorized: number; used: number };

// Assignment is immutable. A single handoff marker records use of every ordered
// slot together, so even repeated slots cannot disagree about which copy was used.
export function draftAssignments(tx: Reader, job: string) {
	return tx.all<DraftCopy & Use & { position: number }>(sql`SELECT c.*,s.position,s.authorized,
		(m.handoff_at IS NOT NULL) AS used FROM draft_member m
		JOIN draft_slot s ON s.batch_id=m.batch_id AND s.member=m.position
		JOIN draft_copy c ON c.batch_id=s.batch_id AND c.file=s.file AND c.copy=s.copy
		WHERE m.job_id=${job} ORDER BY s.position`);
}

export function draftMembers(tx: Reader, batch: string, after = 0) {
	return tx.all<Member>(sql`SELECT job_id,position FROM draft_member
		WHERE batch_id=${batch} AND position>${after} ORDER BY position LIMIT 20`);
}
export function draftMembership(tx: Reader, job: string) {
	return tx.get<{ batch_id: string; position: number }>(
		sql`SELECT batch_id,position FROM draft_member WHERE job_id=${job}`,
	);
}

/** Turso seeks only to the batch for a row-value comparison. Seek the tail of
 * the cursor file and then the remaining files separately, in one snapshot. */
export async function draftCopies(
	tx: Reader,
	batch: string,
	after?: Pick<DraftCopy, "file" | "copy">,
	limit: 20 | 21 = 20,
) {
	const page = after
		? await tx.all<DraftCopy>(sql`SELECT * FROM draft_copy WHERE batch_id=${batch}
		AND file=${after.file} AND copy>${after.copy} ORDER BY copy LIMIT ${limit}`)
		: [];
	if (page.length === limit) return page;
	const rest = await tx.all<DraftCopy>(sql`SELECT * FROM draft_copy WHERE batch_id=${batch}
		AND file>${after?.file ?? 0} ORDER BY file,copy LIMIT ${limit - page.length}`);
	return page.concat(rest);
}

export function draftCopyMembers(tx: Reader, key: CopyKey, after = 0, limit: 20 | 21 = 20) {
	return tx.all<
		Member & Use
	>(sql`SELECT m.job_id,m.position,s.authorized,(m.handoff_at IS NOT NULL) AS used
		FROM draft_slot s JOIN draft_member m ON m.batch_id=s.batch_id AND m.position=s.member
		WHERE s.batch_id=${key.batch} AND s.file=${key.file} AND s.copy=${key.copy} AND s.position=s.file
		AND s.member>${after} ORDER BY s.member LIMIT ${limit}`);
}

function invalid(): never {
	throw new Error("Invalid draft claim.");
}

function reason(copy: DraftCopy): Replacement | null {
	switch (copy.outcome) {
		case "cancelled":
			return "cancelled";
		case "unknown":
		case "unsent":
		case "rejected":
		case "unusable":
			return "failed";
		default:
			return copy.retired;
	}
}

async function reserve(
	tx: InstallationTransaction,
	batch: string,
	job: string,
	slot: DraftSlot,
	now: () => number,
) {
	const { file, copy, transfer } = slot;
	const last = await tx.get<DraftCopy>(sql`SELECT * FROM draft_copy
		WHERE batch_id=${batch} AND file=${file} ORDER BY copy DESC LIMIT 1`);
	if (last?.copy === copy) {
		if (reason(last) || (transfer !== null && transfer !== (last.replacement ?? "first")))
			invalid();
		return last.expires_at ?? Infinity;
	}
	// Idle receipts outlive their dispatch places. They have no waiting member
	// to trigger expiry reconciliation, so retire them with the next reservation.
	if (
		last?.outcome === "stored" &&
		last.retired === null &&
		last.expires_at !== null &&
		last.expires_at <= now()
	) {
		await tx.run(sql`UPDATE draft_copy SET retired='expired'
			WHERE batch_id=${batch} AND file=${file} AND copy=${last.copy}`);
		last.retired = "expired";
	}
	const required = last ? reason(last) : "first";
	if (!required || transfer !== required || copy !== (last?.copy ?? 0) + 1) invalid();
	await tx.run(sql`INSERT INTO draft_copy(batch_id,file,copy,replacement,reserved_by)
		VALUES(${batch},${file},${copy},${required === "first" ? null : required},${job})`);
	return Infinity;
}

export class DraftContractChanged extends Error {}
export class DraftDispatchFull extends Error {}
export class DraftReceiptExpired extends Error {}

export async function draftDispatchFull(tx: Pick<Reader, "get">) {
	return !!(await tx.get(
		sql`SELECT 1 FROM draft_member WHERE live=1 LIMIT 1 OFFSET ${fileDispatchLimit - 1}`,
	));
}

/**
 * Inside the caller's immediate transaction, after exact replay, validation and
 * the single image_job insert. Throw through the transaction to undo all three
 * reservations (job, place and copies). The caller owns draft identity and
 * verifies receipt eligibility in memory before entering this operation.
 */
export async function claimDraftMember(
	tx: InstallationTransaction,
	owner: string,
	job: string,
	batch: string,
	slots: readonly DraftSlot[],
	now: () => number,
	extensionTrial = false,
) {
	if (await draftDispatchFull(tx)) throw new DraftDispatchFull("Draft dispatch full.");
	const row = await tx.get<
		FileOperation & {
			file_references: number | null;
			binding: string;
		}
	>(sql`SELECT provider,model,operation,contract,binding,file_references FROM image_job
		WHERE id=${job} AND state='submitting' AND task_id IS NULL AND dispatch_started_at IS NULL
		AND batch_id IS NULL AND slot IS NULL AND attempt IS NULL AND file_dispatch_place=0
		AND ${
			slots.length
				? sql`file_owner=${owner} AND file_phase='waiting' AND file_references IS NOT NULL`
				: sql`file_owner IS NULL AND file_phase IS NULL AND file_references IS NULL`
		}`);
	if (
		!row ||
		(row.file_references !== null && !validFilePositions(row, row.file_references, slots.length))
	)
		invalid();
	const latest = await tx.get<{ position: number }>(sql`SELECT position FROM draft_member
		WHERE batch_id=${batch} ORDER BY position DESC LIMIT 1`);
	const position = (latest?.position ?? 0) + 1;
	const extension = isExtensionClaim(row);
	if (extension) {
		if (!extensionTrial) throw new DraftContractChanged();
		// The batch fingerprint already matched every ordered input and resolved option.
		// Each member has a distinct claim seal and can also have its own task seal.
		const rows = await tx.all<ImageJob & { handoff_at: number | null }>(sql`
			SELECT *,NULL AS handoff_at FROM image_job WHERE id=${job}
			UNION ALL SELECT j.*,m.handoff_at FROM draft_member m JOIN image_job j ON j.id=m.job_id
			WHERE m.batch_id=${batch} AND m.owner=${owner}
			AND (m.handoff_at IS NULL OR j.dispatch_started_at IS NOT NULL)`);
		const sign = await availableReviewSignerIn(tx);
		if (
			!sign ||
			rows.length !== position ||
			rows.some(
				(member) =>
					member.file_owner !== owner ||
					member.model !== row.model ||
					member.revision !== rows[0].revision ||
					member.quote !== rows[0].quote ||
					member.video_terms !== rows[0].video_terms ||
					!authenticExtensionMember(sign, member, member.handoff_at !== null),
			)
		)
			throw new DraftContractChanged();
	}
	if (latest) {
		const first = await tx.get<{
			job_id: string;
			same: number;
		}>(sql`SELECT m.job_id,(a.contract IS b.contract) AS same FROM draft_member m
			JOIN image_job a ON a.id=m.job_id JOIN image_job b ON b.id=${job}
			WHERE m.batch_id=${batch} AND m.position=1 AND m.owner=${owner}
			AND a.provider=b.provider AND a.revision=b.revision AND a.model=b.model
			AND a.operation IS b.operation AND a.file_references IS b.file_references`);
		if (!first) invalid();
		if (isProductionOriginal(job) || isProductionOriginal(first.job_id)) {
			// Production members carry different seals even on identical requests.
			// Check all earlier members, including those already acknowledged.
			const rows = await tx.all<ImageJob>(sql`SELECT * FROM image_job WHERE id=${job} OR id IN
				(SELECT job_id FROM draft_member WHERE batch_id=${batch})`);
			if (rows.length !== position) throw new DraftContractChanged();
			const sign = await reviewSignerIn(tx);
			// An offline Pro draft can group locally authenticated claims from the
			// same archive. Membership never authorizes a send or a status read.
			const trial = isSharedOriginal(job) && sharedVersion(row.binding) === 6;
			const pair = isSharedOriginal(job) && row.binding?.startsWith(pairBindingPrefix);
			let sharedProfile: unknown;
			let stamp: string | undefined;
			for (const member of rows) {
				if (
					member.revision !== rows[0].revision ||
					member.model !== row.model ||
					isSharedOriginal(member.id) !== isSharedOriginal(job) ||
					!(pair
						? validPairClaim(member, sign, "replay")
						: trial
							? sharedVersion(member.binding) === 6 && validSharedClaim(member, sign, "replay")
							: await authenticProductionClaim(member, async () => sign))
				)
					throw new DraftContractChanged();
				// The composer fingerprint covers the exact inputs. Compare authenticated delivery
				// profiles here, leaving the quote and per-job seals to each fresh Review.
				if (isSharedOriginal(job)) {
					if (!member.contract) throw new DraftContractChanged();
					const { delivery: profile, candidateStamp } = JSON.parse(member.contract);
					// Earlier pairs can finish and replay, but cannot join a fresh draft.
					if (pair && profile.version !== 2) throw new DraftContractChanged();
					if (trial) {
						stamp ??= candidateStamp;
						if (stamp !== candidateStamp) throw new DraftContractChanged();
					}
					sharedProfile ??= profile;
					if (!isDeepStrictEqual(sharedProfile, profile)) throw new DraftContractChanged();
				}
			}
		} else if (!extension && !first.same) invalid();
		const previous = await draftAssignments(tx, first.job_id);
		if (
			previous.length !== slots.length ||
			previous.some((s, i) => s.position !== slots[i].position || s.file !== slots[i].file)
		)
			invalid();
	}
	await tx.run(sql`INSERT INTO draft_member(job_id,batch_id,position,owner)
		VALUES(${job},${batch},${position},${owner})`);
	const seen = new Map<number, DraftSlot>();
	let last = 0;
	let deadline = Infinity;
	for (const slot of slots) {
		if (
			!Number.isInteger(slot.position) ||
			slot.position <= last ||
			slot.position > (row.file_references ?? 0)
		)
			invalid();
		last = slot.position;
		if (slot.position === slot.file) {
			deadline = Math.min(deadline, await reserve(tx, batch, job, slot, now));
			seen.set(slot.file, slot);
		} else {
			const original = seen.get(slot.file);
			if (!original || original.copy !== slot.copy || original.transfer !== slot.transfer)
				invalid();
		}
		await tx.run(sql`INSERT INTO draft_slot(batch_id,member,position,file,copy,authorized)
			VALUES(${batch},${position},${slot.position},${slot.file},${slot.copy},${Number(slot.transfer !== null)})`);
	}
	// Every reused receipt must still be valid after the final slot write.
	if (deadline <= now()) throw new DraftReceiptExpired();
	return position;
}

/** Release after the local key is dropped. A stopped grant owner still occupies a place. */
export async function releaseDraftMember(tx: InstallationTransaction, owner: string, job: string) {
	return !!(await tx.get(sql`UPDATE draft_member SET live=0 WHERE job_id=${job} AND owner=${owner} AND live=1
		AND EXISTS(SELECT 1 FROM image_job WHERE id=${job} AND state<>'submitting')
		AND NOT EXISTS(SELECT 1 FROM draft_copy WHERE granted_to=${job} AND outcome IN ('granted','uploading','retrying'))
		RETURNING job_id`));
}

export type DraftStop =
	| FileStop
	| {
			file: number | null;
			reason: FileStop | null;
			detail?: Pick<StopFileJob, "rejection" | "other" | "until" | "pendingHold">;
			phase: "unsent" | "stored" | "upload-unknown" | "upload-rejected";
	  };

/** A stop can precede the last grant's settlement or follow it. Only a
 * definite POST by this job can earn the bounded closing balance read. */
export async function settleStoppedWallet(tx: InstallationTransaction, job: string, now: number) {
	const stopped = await tx.get(sql`SELECT 1 FROM image_job WHERE id=${job}
		AND wallet_open=1 AND wallet_finish_by IS NULL AND state IN ('rejected','unknown')`);
	if (!stopped) return;
	const slots = await draftAssignments(tx, job);
	const grants = slots.filter((s) => s.granted_to === job);
	if (grants.some((s) => s.settled_at === null)) return;
	const read = grants.some((s) => s.attempts > 0) && !slots.some((s) => s.uncertain);
	await tx.run(sql`UPDATE image_job SET wallet_open=${Number(read)},
		wallet_finish_by=${read ? now + 10_000 : null} WHERE id=${job}`);
}

/** A stopped member immediately ceases to authorize grants. In the same transaction
 * the caller cancels newly orphaned reservations and stops their waiting members.
 * A grant already won stays with its initiator through settlement. */
export async function stopDraftMember(
	tx: InstallationTransaction,
	owner: string,
	job: string,
	stop: DraftStop,
	now: number,
) {
	// A dependency cancellation also stops a job with its own separate grant.
	const beforeGrant = stop === "cancelled" || stop === "key-changed";
	const { file, reason, phase } =
		typeof stop === "string" ? { file: null, reason: stop, phase: "unsent" } : stop;
	const detail = typeof stop === "string" ? undefined : stop.detail;
	const stopped =
		await tx.get(sql`UPDATE image_job SET state=${phase === "upload-unknown" ? "unknown" : "rejected"},
		file_stop=${reason},file_stop_slot=${file},file_other_slot=${detail?.other ?? null},rejection=${detail?.rejection ?? null},retry_at=${detail?.pendingHold ?? detail?.until ?? null},
		file_phase=CASE WHEN file_phase IS NULL THEN NULL ELSE ${phase} END,
		updated_at=${now},phase_changed_at=${now},submission_recorded_at=${now}
		WHERE id=${job} AND state='submitting' AND task_id IS NULL
		AND EXISTS(SELECT 1 FROM draft_member WHERE job_id=${job} AND owner=${owner} AND live=1 AND handoff_at IS NULL)
		${beforeGrant ? sql`AND dispatch_started_at IS NULL AND file_phase='waiting'` : sql.empty()}
		RETURNING id`);
	if (stopped) await settleStoppedWallet(tx, job, now);
	return !!stopped;
}
