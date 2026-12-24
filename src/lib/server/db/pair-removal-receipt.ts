import { isDeepStrictEqual } from "node:util";
import { sql } from "drizzle-orm";
import { resultExpiresAt } from "../services/jobs/result-window";
import { validPairClaim } from "../services/queue/contracts/happywan-pair-claim";
import { capture } from "../services/queue/contracts/original-delivery";
import { validSeedancePairAgreement } from "../services/queue/contracts/seedance-pair-claim";
import { standaloneSharedJob } from "../services/queue/contracts/shared-video-claim";
import { sameContract } from "../services/queue/review-signature";
import { deliveryRevision } from "./delivery-revision";
import type { ImageJob } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import { deliveryIdentity } from "./job-delivery";
import { firstPairWork, type PairMember, pairAttempt } from "./pair-completion";
import { validPairGeneration } from "./pair-intent";
import { initialPairSql, isolatedPair, isolatedPairSql } from "./pair-isolation";
import { availableReviewSignerIn } from "./review-signature";
import { pairMarkerPresent, pairRemovalState } from "./set-retry";

export type RemovalProfile = "happywan" | "seedance";
export type DiscardMode = "ordinary" | { seedanceJob: string; revision: string };
type Reader = Pick<InstallationTransaction, "all" | "get">;
const limit = 4096;
// A lost or reassigned tombstone may still own a private file. If we cannot
// establish the complete reservation set, suspend the generic orphan sweep.
export async function removalReservations(db: Reader, mode: DiscardMode = "ordinary") {
	const keep = new Set<string>();
	for (const { id } of await db.all<{ id: string }>(
		sql`SELECT id FROM image_job WHERE ${pairRemovalState} OR (save_hold='removed' AND ${pairMarkerPresent})`,
	)) {
		// Only rollback of a newly linked Seedance capture may proceed while
		// the offline removal fixture still has files on disk.
		const discard = mode !== "ordinary";
		const intent =
			(await pendingRemoval(db, id)) ??
			(discard ? await pendingRemoval(db, id, "seedance") : undefined);
		if (!intent) {
			if (await completedRemoval(db, id)) continue;
			if (discard && (await completedRemoval(db, id, "seedance"))) {
				// A confirmation has no filenames. If publication committed but its
				// reply was lost, this writer's file may have belonged to that pair.
				if (mode.seedanceJob === id) keep.add(mode.revision);
				continue;
			}
			return;
		}
		for (const file of intent.files) keep.add(file.revision);
	}
	return keep;
}

type Position = 1 | 2;
type File = {
	position: Position;
	generation: number;
	role: "primary" | "candidate" | "displaced";
	available: number | null;
	revision: string;
	attempt: string;
	digest: string;
};
export type Charge = {
	position: Position;
	generation: number;
	rank: number;
	token: string;
	kind: "transfer" | "candidate" | "retirement";
};
function terminalDetails(retryUntil: number, cause: unknown) {
	const reason = typeof cause === "string" && /^[a-z-]{1,64}$/.test(cause) ? cause : undefined;
	return JSON.stringify({ retryUntil, reason });
}
function terminal(
	{ position, hold, outcome, tries, details, reason, cutoff, generation, cause }: PairMember,
	end: number,
	advanced: boolean,
) {
	const prior = details && JSON.parse(details);
	const deadline = prior?.retryUntil;
	const retryUntil =
		deadline === undefined
			? end
			: Number.isSafeInteger(deadline) && deadline >= 0 && deadline === cutoff
				? Math.min(end, deadline)
				: 0;
	return {
		position,
		hold,
		outcome,
		tries,
		details: terminalDetails(retryUntil, reason ?? prior?.reason),
		...(advanced && { generation, cause }),
	};
}
type Terminal = ReturnType<typeof terminal>;
function removalIntent(members: PairMember[], end: number, advanced: boolean) {
	const files: File[] = [];
	const charges: Charge[] = [];
	for (const m of members) {
		const {
			position,
			original,
			writing_attempt: attempt,
			digest,
			candidate,
			retirement,
			rank,
			staging_token: token,
		} = m;
		const identity = { position, generation: m.generation };
		if (original && attempt && digest)
			files.push({
				...identity,
				role: "primary",
				revision: original,
				attempt,
				digest,
				available: m.available,
			});
		if (candidate)
			files.push({
				...identity,
				role: "candidate",
				revision: candidate.revision,
				attempt: candidate.writing_attempt,
				digest: candidate.digest,
				available: candidate.available,
			});
		if (retirement)
			files.push({
				...identity,
				role: "displaced",
				revision: retirement.revision,
				attempt: retirement.attempt,
				digest: retirement.digest,
				available: null,
			});
		if (rank && token)
			charges.push({
				...identity,
				rank,
				token,
				kind: candidate ? "candidate" : retirement ? "retirement" : "transfer",
			});
	}
	return { members: members.map((m) => terminal(m, end, advanced)), files, charges };
}
type Intent = ReturnType<typeof removalIntent>;
type Generation = Pick<PairMember, "generation" | "cause">;
async function evidence(db: Reader, job: ImageJob, rows: Generation[], profile: RemovalProfile) {
	if (!rows.every(({ generation, cause }) => validPairGeneration(generation, cause))) return;
	// Use the member rows to select the signing purpose, never the incoming envelope.
	const advanced = rows.some((m) => m.generation > 1);
	// Two malformed values can close the same window. Bind the stored type and
	// value before conversion to a JS number or string can lose information.
	const expiry = await db.get<{
		type: string;
		value: string | null;
	}>(sql`SELECT typeof(expires_at) AS type,
		CASE typeof(expires_at)
			WHEN 'integer' THEN CAST(expires_at AS TEXT)
			WHEN 'real' THEN printf('%!.26g',expires_at)
			WHEN 'text' THEN hex(expires_at)
			WHEN 'blob' THEN hex(expires_at)
		END AS value FROM image_job WHERE id=${job.id}`);
	const sign = await availableReviewSignerIn(db);
	if (!expiry || !sign || !job.task_id) return;
	if (profile === "seedance") {
		// A v1 proof omits generation and cause. Require the original completion
		// rows even when authenticating a confirmation after a restart.
		if (
			rows.length !== 2 ||
			advanced ||
			!standaloneSharedJob(job) ||
			!validSeedancePairAgreement(job, sign, "handoff")
		)
			return;
	} else if (!validPairClaim(job, sign)) return;
	const end = expiry.type === "null" || expiry.type === "integer" ? (resultExpiresAt(job) ?? 0) : 0;
	const identity = deliveryIdentity(job);
	return {
		end,
		advanced,
		receipt: (pairRemoval: Intent) =>
			JSON.stringify({
				pairRemoval,
				seal: sign(advanced ? "pair-removal-v2" : "pair-removal-v1", identity, expiry, pairRemoval),
			}),
		proof: (members: Terminal[], nextEnd = end) =>
			JSON.stringify({
				pairRemoved: advanced ? 2 : 1,
				seal: sign(
					advanced ? "pair-removed-v2" : "pair-removed-v1",
					identity,
					nextEnd === end ? expiry : { type: "integer", value: String(nextEnd) },
					"removed",
					members,
				),
			}),
	};
}

export async function issueRemoval(
	db: Reader,
	job: ImageJob,
	members: PairMember[],
	profile: RemovalProfile = "happywan",
) {
	const context = await evidence(db, job, members, profile);
	if (!context) return;
	const intent = removalIntent(members, context.end, context.advanced);
	const raw = context.receipt(intent);
	if (Buffer.byteLength(raw) > limit) return;
	return { intent, raw };
}

// Only authenticated joint removal can leave a hold without blocking Refresh.
export async function isolatedPairRead(db: Reader, id: string) {
	const job = await db.get<Pick<ImageJob, "save_hold" | "save_outcome"> & { hasStorage: number }>(
		sql`SELECT save_hold,save_outcome,
  (completion_seen=1 OR EXISTS(SELECT 1 FROM gallery_original WHERE job_id=image_job.id)
   OR EXISTS(SELECT 1 FROM gallery_original_removal WHERE job_id=image_job.id)) AS hasStorage
  FROM image_job WHERE id=${id} AND ${isolatedPairSql}
  AND (save_outcome IS NOT NULL OR ${initialPairSql})`,
	);
	if (!job) return false;
	if (job.save_hold === "removed")
		return !!((await completedRemoval(db, id)) || (await pendingRemoval(db, id)));
	return (
		job.save_hold === null &&
		// Authenticate fileless staging claims too. Before completion the status
		// read can still recover billing, but cannot recreate existing members.
		((job.save_outcome === null && !job.hasStorage) ||
			!!(await firstPairWork(db, id, Number.MAX_SAFE_INTEGER, "settle")))
	);
}

async function terminalPair(db: Reader, id: string, profile: RemovalProfile) {
	const job = await db.get<ImageJob>(
		sql`SELECT * FROM image_job WHERE id=${id} AND save_hold='removed' AND state='completed' AND completion_seen=1 AND save_attempt IS NULL AND save_due IS NULL AND save_outcome IS NOT NULL`,
	);
	const raw = job?.save_outcome;
	if (!job || typeof raw !== "string" || Buffer.byteLength(raw) > limit) return;
	if (
		!(await isolatedPair(db, id)) ||
		(await db.get(sql`SELECT 1 FROM gallery_original WHERE job_id=${id}`))
	)
		return;
	const rows = await db.all<
		Terminal & Generation
	>(sql`SELECT position,hold,outcome,tries,details,generation,cause FROM gallery_pair_member WHERE job_id=${id}
 AND due IS NULL AND attempt IS NULL AND claimed_at IS NULL AND revision IS NULL AND width IS NULL AND height IS NULL AND saved_at IS NULL AND duration_ms IS NULL ORDER BY position DESC`);
	if (rows.length !== 2 || rows[0].position !== 2 || rows[1].position !== 1) return;
	const context = await evidence(db, job, rows, profile);
	if (!context) return;
	// Keep the original confirmation byte-identical for two completion members.
	const members = context.advanced ? rows : rows.map(({ generation, cause, ...member }) => member);
	const history = [];
	for (const row of rows) {
		const { details } = row;
		if (!details || details.length > limit) return;
		try {
			const { retryUntil, reason }: { retryUntil: number; reason?: string } = JSON.parse(details);
			if (
				!Number.isSafeInteger(retryUntil) ||
				retryUntil < 0 ||
				retryUntil > context.end ||
				details !== terminalDetails(retryUntil, reason)
			)
				return;
			history.push({ ...row, retryUntil, reason });
		} catch {
			return;
		}
	}
	return { job, raw, context, members, history };
}

// The proof authenticates the final rows only. It carries no filenames.
async function verifiedRemoval(db: Reader, id: string, profile: RemovalProfile = "happywan") {
	const pair = await terminalPair(db, id, profile);
	if (
		!pair ||
		!sameContract(pair.raw, pair.context.proof(pair.members)) ||
		(await db.get(sql`SELECT 1 FROM gallery_original_removal WHERE job_id=${id}
		UNION ALL SELECT 1 FROM gallery_staging WHERE job_id=${id} LIMIT 1`))
	)
		return;
	const { job, raw, context, members, history } = pair;
	return { context, members, snapshot: { job, raw, end: context.end, members: history } };
}

export async function completedRemovalSnapshot(db: Reader, id: string) {
	return (await verifiedRemoval(db, id))?.snapshot;
}

export async function completedRemoval(
	db: Reader,
	id: string,
	profile: RemovalProfile = "happywan",
) {
	return (await verifiedRemoval(db, id, profile))?.snapshot.raw;
}

// Use inside the observation transaction when neither position enters Save.
// Derive the new proof from the authenticated rows before any writes.
export async function narrowCompletedRemoval(
	tx: InstallationTransaction,
	id: string,
	raw: string,
	limits: { end?: number; frameUntil?: number; videoUntil?: number },
) {
	const pair = await verifiedRemoval(tx, id);
	if (!pair || pair.snapshot.raw !== raw) throw Error("Pair removal changed");
	const { context, members, snapshot } = pair;
	const [frame, video] = snapshot.members;
	const {
		end = context.end,
		frameUntil = frame.retryUntil,
		videoUntil = video.retryUntil,
	} = limits;
	if (
		!Number.isSafeInteger(end) ||
		end < 0 ||
		end > context.end ||
		!Number.isSafeInteger(frameUntil) ||
		frameUntil < 0 ||
		frameUntil > frame.retryUntil ||
		!Number.isSafeInteger(videoUntil) ||
		videoUntil < 0 ||
		videoUntil > video.retryUntil
	)
		throw Error("Invalid removal deadline");
	if (end === context.end && frameUntil === frame.retryUntil && videoUntil === video.retryUntil)
		return snapshot;

	const next = [
		{ ...members[0], details: terminalDetails(Math.min(end, frameUntil), frame.reason) },
		{ ...members[1], details: terminalDetails(Math.min(end, videoUntil), video.reason) },
	];
	const proof = context.proof(next, end);
	for (const [i, member] of next.entries()) {
		if (member.details === members[i].details) continue;
		if (
			!(await tx.get(sql`UPDATE gallery_pair_member SET details=${member.details}
			WHERE job_id=${id} AND position=${member.position} AND details=${members[i].details} RETURNING position`))
		)
			throw Error("Removed member changed");
	}
	const expiry = end < context.end ? sql`expires_at=${end},` : sql.empty();
	if (
		!(await tx.get(sql`UPDATE image_job SET ${expiry} save_outcome=${proof}
		WHERE id=${id} AND save_hold='removed' AND save_outcome=${raw} AND expires_at IS ${snapshot.job.expires_at} RETURNING id`))
	)
		throw Error("Pair removal changed");
	const changed = await completedRemovalSnapshot(tx, id);
	if (
		!changed ||
		!isDeepStrictEqual(changed.job, {
			...snapshot.job,
			expires_at: end < context.end ? end : snapshot.job.expires_at,
			save_outcome: proof,
		})
	)
		throw Error("Removal deadlines changed");
	return changed;
}

export async function pendingRemoval(db: Reader, id: string, profile: RemovalProfile = "happywan") {
	return (await pendingReceipt(db, id, profile))?.intent;
}

// Only the issuer constructs the body. Compare the complete canonical envelope
// before interpreting fields. SQL alone cannot authenticate a removal filename.
export async function pendingReceipt(db: Reader, id: string, profile: RemovalProfile = "happywan") {
	const pair = await terminalPair(db, id, profile);
	if (!pair) return;
	const { job, raw, context, members } = pair;
	let intent: Intent;
	try {
		intent = JSON.parse(raw).pairRemoval;
		if (!intent || !sameContract(raw, context.receipt(intent))) return;
	} catch {
		return;
	}
	if (!isDeepStrictEqual(members, intent.members)) return;
	const { files, charges } = intent;
	const removed = await db.all<{ revision: string }>(
		sql`SELECT revision FROM gallery_original_removal WHERE job_id=${id}`,
	);
	const tombstones = new Set(removed.map((r) => r.revision));
	const tokens = new Set<string>();
	for (const file of files) {
		if (
			!tombstones.delete(file.revision) ||
			!pairAttempt.test(file.attempt) ||
			tokens.has(file.attempt) ||
			!/^[a-f0-9]{64}$/.test(file.digest) ||
			deliveryRevision(job, file.attempt, file.position, file.digest) !== file.revision ||
			(await db.get(sql`SELECT 1 FROM gallery_original WHERE revision=${file.revision}
				UNION ALL SELECT 1 FROM gallery_pair_member WHERE revision=${file.revision} LIMIT 1`))
		)
			return;
		tokens.add(file.attempt);
	}
	if (tombstones.size) return;
	const staged = await db.all(
		sql`SELECT media_position AS position,position AS rank,attempt AS token,bytes FROM gallery_staging WHERE job_id=${id} ORDER BY media_position DESC`,
	);
	if (
		!isDeepStrictEqual(
			staged,
			charges.map(({ position, rank, token }) => ({ position, rank, token, bytes: capture.bytes })),
		)
	)
		return;
	for (const { token, kind } of charges) {
		if (kind === "transfer" && tokens.has(token)) return;
		tokens.add(token);
	}
	for (const token of tokens) {
		if (
			await db.get(sql`SELECT 1 FROM gallery_pair_member WHERE attempt=${token}
 UNION ALL SELECT 1 FROM image_job WHERE save_attempt=${token}
 UNION ALL SELECT 1 FROM gallery_original WHERE writing_attempt=${token}
 UNION ALL SELECT 1 FROM gallery_staging WHERE attempt=${token} AND job_id<>${id} LIMIT 1`)
		)
			return;
	}
	// Only seal the authenticated state after sync, never a new snapshot
	// that might have changed while releasing the charges.
	return { intent, raw, confirm: () => context.proof(members) };
}
