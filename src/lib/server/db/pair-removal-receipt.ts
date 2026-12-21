import { isDeepStrictEqual } from "node:util";
import { sql } from "drizzle-orm";
import { resultExpiresAt } from "../services/jobs/result-window";
import { validPairClaim } from "../services/queue/contracts/happywan-pair-claim";
import { capture } from "../services/queue/contracts/original-delivery";
import { sameContract } from "../services/queue/review-signature";
import { deliveryRevision } from "./delivery-revision";
import type { ImageJob } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import { deliveryIdentity } from "./job-delivery";
import { firstPairWork, type PairMember, pairAttempt } from "./pair-completion";
import { initialPairSql, isolatedPair, isolatedPairSql } from "./pair-isolation";
import { availableReviewSignerIn } from "./review-signature";
import { pairMarkerPresent, pairRemovalState } from "./set-retry";

type Reader = Pick<InstallationTransaction, "all" | "get">;
const limit = 4096;
// A lost or reassigned tombstone may still own a private file. If we cannot
// establish the complete reservation set, suspend the generic orphan sweep.
export async function removalReservations(db: Reader) {
	const keep = new Set<string>();
	for (const { id } of await db.all<{ id: string }>(
		sql`SELECT id FROM image_job WHERE ${pairRemovalState} OR (save_hold='removed' AND ${pairMarkerPresent})`,
	)) {
		const intent = await pendingRemoval(db, id);
		if (!intent) {
			if (await completedRemoval(db, id)) continue;
			return;
		}
		for (const file of intent.files) keep.add(file.revision);
	}
	return keep;
}

type Position = 1 | 2;
type File = {
	position: Position;
	generation: 1;
	role: "primary" | "candidate" | "displaced";
	available: number | null;
	revision: string;
	attempt: string;
	digest: string;
};
export type Charge = {
	position: Position;
	generation: 1;
	rank: number;
	token: string;
	kind: "transfer" | "candidate" | "retirement";
};
function terminalDetails(retryUntil: number, cause: unknown) {
	const reason = typeof cause === "string" && /^[a-z-]{1,64}$/.test(cause) ? cause : undefined;
	return JSON.stringify({ retryUntil, reason });
}
function terminal(
	{ position, hold, outcome, tries, details, reason, cutoff }: PairMember,
	end: number,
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
	};
}
type Terminal = ReturnType<typeof terminal>;
function removalIntent(members: PairMember[], end: number) {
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
		const identity = { position, generation: 1 as const };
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
	return { members: members.map((m) => terminal(m, end)), files, charges };
}
type Intent = ReturnType<typeof removalIntent>;
// Two malformed values can close the same window. Bind the stored type and
// value before conversion to a JS number or string can lose information.
async function evidence(db: Reader, job: ImageJob) {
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
	if (!expiry || !sign || !job.task_id || !validPairClaim(job, sign)) return;
	const end = expiry.type === "null" || expiry.type === "integer" ? (resultExpiresAt(job) ?? 0) : 0;
	const identity = deliveryIdentity(job);
	return {
		end,
		receipt: (pairRemoval: Intent) =>
			JSON.stringify({
				pairRemoval,
				seal: sign("pair-removal-v1", identity, expiry, pairRemoval),
			}),
		proof: (members: Terminal[]) =>
			JSON.stringify({
				pairRemoved: 1,
				seal: sign("pair-removed-v1", identity, expiry, "removed", members),
			}),
	};
}

export async function issueRemoval(db: Reader, job: ImageJob, members: PairMember[]) {
	const context = await evidence(db, job);
	if (!context) return;
	const intent = removalIntent(members, context.end);
	return { intent, raw: context.receipt(intent) };
}

// Only authenticated joint removal can leave a hold without blocking Refresh.
export async function isolatedPairRead(db: Reader, id: string) {
	const job = await db.get<Pick<ImageJob, "save_hold" | "save_outcome">>(
		sql`SELECT save_hold,save_outcome FROM image_job WHERE id=${id} AND ${isolatedPairSql}
 AND (save_outcome IS NOT NULL OR ${initialPairSql})`,
	);
	if (!job) return false;
	if (job.save_hold === "removed")
		return !!((await completedRemoval(db, id)) || (await pendingRemoval(db, id)));
	return (
		job.save_hold === null &&
		(job.save_outcome === null ||
			!!(await firstPairWork(db, id, Number.MAX_SAFE_INTEGER, "settle")))
	);
}

async function terminalPair(db: Reader, id: string) {
	const job = await db.get<ImageJob>(
		sql`SELECT * FROM image_job WHERE id=${id} AND save_hold='removed' AND state='completed' AND completion_seen=1 AND save_attempt IS NULL AND save_due IS NULL AND save_outcome IS NOT NULL`,
	);
	const raw = job?.save_outcome;
	if (!job || typeof raw !== "string" || raw.length > limit) return;
	const context = await evidence(db, job);
	if (
		!context ||
		!(await isolatedPair(db, id)) ||
		(await db.get(sql`SELECT 1 FROM gallery_original WHERE job_id=${id}`))
	)
		return;
	const members =
		await db.all<Terminal>(sql`SELECT position,hold,outcome,tries,details FROM gallery_pair_member WHERE job_id=${id} AND generation=1 AND cause='completion'
 AND due IS NULL AND attempt IS NULL AND claimed_at IS NULL AND revision IS NULL AND width IS NULL AND height IS NULL AND saved_at IS NULL AND duration_ms IS NULL ORDER BY position DESC`);
	if (members.length !== 2 || members[0].position !== 2 || members[1].position !== 1) return;
	for (const { details } of members) {
		if (!details || details.length > limit) return;
		try {
			const { retryUntil, reason } = JSON.parse(details);
			if (
				!Number.isSafeInteger(retryUntil) ||
				retryUntil < 0 ||
				retryUntil > context.end ||
				details !== terminalDetails(retryUntil, reason)
			)
				return;
		} catch {
			return;
		}
	}
	return { job, raw, context, members };
}

// The proof authenticates the final rows only. It carries no filenames.
export async function completedRemoval(db: Reader, id: string) {
	const pair = await terminalPair(db, id);
	if (
		!pair ||
		!sameContract(pair.raw, pair.context.proof(pair.members)) ||
		(await db.get(sql`SELECT 1 FROM gallery_original_removal WHERE job_id=${id}
		UNION ALL SELECT 1 FROM gallery_staging WHERE job_id=${id} LIMIT 1`))
	)
		return;
	return pair.raw;
}

export async function pendingRemoval(db: Reader, id: string) {
	return (await pendingReceipt(db, id))?.intent;
}

// Only the issuer constructs the body. Compare the complete canonical envelope
// before interpreting fields. SQL alone cannot authenticate a removal filename.
export async function pendingReceipt(db: Reader, id: string) {
	const pair = await terminalPair(db, id);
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
