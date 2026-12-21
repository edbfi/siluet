import { inventoryFreshMs } from "../../shared/providers/inventory";
import { resultExpiresAt } from "../services/jobs/result-window";
import { storedBilling } from "../services/jobs/settlement";
import { recoverableSavePause } from "../services/jobs/state";
import { AccessError } from "../services/owner/access-error";
import { isSharedOriginal, sameContract } from "../services/queue/review-signature";
import { type ImageJob, isReadPaused } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import { deliveryIdentity } from "./job-delivery";
import { sessionDeadline } from "./owner-proofs";
import { firstPairWork, type PairMember, pairAttempt } from "./pair-completion";
import { pairListing } from "./pair-dispatch";
import { completedRemovalSnapshot } from "./pair-removal-receipt";
import { nextProviderStart } from "./provider-gate";
import { reviewSignerIn } from "./review-signature";
import { policy } from "./security-state";
import { readAllowedAt } from "./status-cycle";

type Position = 1 | 2;
type Readable = (job: ImageJob, tx: InstallationTransaction) => Promise<boolean>;
type Reserved = { token: string; until: number; prior: ImageJob; settling?: boolean };
export type PairAgainAction = { id: string; digest: string; signature: string };
export type PairRetryAction = PairAgainAction & { position: Position };
type ReadOption = {
	expiresAt: number;
	delay?: "clock" | "cooldown" | "pending";
	until?: number;
	signature?: string;
};
export type PairRetryOption = ReadOption & {
	position: Position;
	reason:
		| "not-returned"
		| "invalid-link"
		| "download"
		| "read"
		| "disk"
		| "destination"
		| "damaged";
};
export type PairAgainOption = ReadOption & { positions: Position[] };
export type PairAgainAuthorization = {
	job: ImageJob;
	removal: NonNullable<Awaited<ReturnType<typeof completedRemovalSnapshot>>>;
	checkedAt: number;
	end: number;
};
export type PairRetryAuthorization = {
	job: ImageJob;
	members: PairMember[];
	checkedAt: number;
	end: number;
	position: Position;
};

export function pairRetryReason(m: PairMember): PairRetryOption["reason"] | undefined {
	if (
		m.hold !== "failed" ||
		m.due !== null ||
		m.attempt !== null ||
		m.rank !== null ||
		m.generation === Number.MAX_SAFE_INTEGER ||
		!m.details
	)
		return;
	// A stopped replacement can retain its prior revision after cleanup releases the rank.
	if (m.original !== null) {
		if (
			m.outcome === "damaged" &&
			m.classification === "damaged" &&
			m.available === 1 &&
			m.cutoff !== null &&
			(m.details === JSON.stringify({ retryUntil: m.cutoff }) ||
				m.details === JSON.stringify({ retryUntil: m.cutoff, previousRevision: m.original }))
		)
			return "damaged";
		return;
	}
	const { reason } = JSON.parse(m.details);
	// Only a terminal record written for this position can authorize a new transfer.
	if (m.details !== JSON.stringify({ retryUntil: m.cutoff ?? undefined, reason })) return;
	if (m.outcome === "missing" && reason === "not-returned") return reason;
	if (
		m.outcome === "failed" &&
		(reason === "invalid-link" ||
			reason === "download" ||
			reason === "read" ||
			reason === "disk" ||
			reason === "destination")
	)
		return reason;
}

function undisputed(job: ImageJob) {
	if (job.billing === null) return true;
	try {
		const billing = storedBilling(job);
		return !!billing && ["unknown", "pending", "settled", "refunded"].includes(billing.status);
	} catch {
		return false;
	}
}

async function retryWork(tx: InstallationTransaction, id: string) {
	const work = await firstPairWork(tx, id, Number.MAX_SAFE_INTEGER, "settle");
	if (!work) return;
	const pending = work.members.some(
		(m) =>
			m.rank !== null || m.due !== null || m.outcome === "captured" || m.candidate || m.retirement,
	);
	return { ...work, pending };
}

// Verify the current pair in the caller's transaction. On send and commit the
// three read fields belong to our reservation. All other fields must still
// match the signed detail page, including both members and the raw intent.
async function snapshot<T extends { job: ImageJob; members: unknown[]; pending?: boolean }>(
	tx: InstallationTransaction,
	id: string,
	digest: string,
	now: number,
	readable: Readable,
	load: (tx: InstallationTransaction, id: string) => Promise<T | undefined>,
	reserved?: Reserved,
) {
	if (
		typeof id !== "string" ||
		!isSharedOriginal(id) ||
		typeof digest !== "string" ||
		!digest ||
		!Number.isSafeInteger(now) ||
		now < 0
	)
		return;
	let sessionEnd: number;
	try {
		await policy(tx);
		sessionEnd = await sessionDeadline(tx, digest, now);
	} catch (error) {
		if (error instanceof AccessError) return;
		throw error;
	}
	const work = await load(tx, id);
	if (!work) return;
	const { job, members } = work;
	const end = resultExpiresAt(job) ?? 0;
	if (
		!Number.isSafeInteger(sessionEnd) ||
		now >= sessionEnd ||
		(!reserved?.settling && now >= end) ||
		!undisputed(job) ||
		(isReadPaused(job.pause_reason) && !recoverableSavePause(job.pause_reason)) ||
		!job.video_observation_id ||
		!pairAttempt.test(job.video_observation_id) ||
		(job.read_token !== null &&
			(job.read_token !== job.video_observation_id || job.next_read_at === null))
	)
		return;
	if (
		reserved &&
		(job.read_token !== reserved.token ||
			job.video_observation_id !== reserved.token ||
			job.next_read_at !== reserved.until ||
			!Number.isSafeInteger(reserved.until) ||
			now >= reserved.until ||
			reserved.prior.id !== id ||
			reserved.prior.created_at !== job.created_at ||
			reserved.prior.video_observation_id === reserved.token)
	)
		return;
	const checkedAt = await pairListing(tx, job, now);
	if (checkedAt === null || !(await readable(job, tx))) return;
	const prior = reserved?.prior ?? job;
	const last = job.updated_at ?? job.submission_recorded_at;
	const next = readAllowedAt(prior);
	if (
		last === null ||
		!Number.isSafeInteger(last) ||
		last < (job.submission_recorded_at ?? Infinity) ||
		!Number.isSafeInteger(next) ||
		next < 0
	)
		return;
	// A new provider hold must prevent handoff, but cannot undo a reply already received.
	const providerStart = reserved?.settling
		? 0
		: await nextProviderStart(tx, "toapis", "query", now);
	const until = Math.max(next, providerStart);
	if (!Number.isSafeInteger(until)) return;
	const reading = prior.read_token !== null && now < next;
	const sign = await reviewSignerIn(tx);
	const signature = (position: Position | "both") =>
		sign(
			position === "both" ? "happywan-pair-again-v1" : "happywan-pair-retry-v1",
			1,
			digest,
			position,
			deliveryIdentity(job),
			job.billing,
			job.pause_reason,
			job.save_hold,
			job.save_outcome,
			job.expires_at,
			job.read_failures,
			job.updated_at,
			prior.read_token,
			prior.next_read_at,
			prior.video_observation_id,
			members,
		);
	const earliest = Math.max(last, until);
	// A pending read can finish early. An independent provider hold still applies.
	const reachable = (deadline: number) =>
		last < deadline && providerStart < deadline && (reading || next < deadline);
	const option = (
		position: Position | "both",
		cutoff: number,
		refreshAt = cutoff,
	): ReadOption | undefined => {
		const deadline = Math.min(end, cutoff);
		if (!reachable(deadline)) return;
		const offerEnd = Math.min(deadline, sessionEnd, checkedAt + inventoryFreshMs);
		const expiresAt = Math.min(offerEnd, refreshAt);
		if (work.pending) return { expiresAt, delay: "pending" };
		if (now < earliest)
			return {
				expiresAt,
				delay: now < last ? "clock" : reading ? "pending" : "cooldown",
				until: earliest < offerEnd ? earliest : undefined,
			};
		return { expiresAt, signature: signature(position) };
	};
	return {
		work,
		end,
		sessionEnd,
		checkedAt,
		reachable,
		option,
		signature,
		ready: !work.pending && now >= last && now >= until,
	};
}

export async function pairRetryOptions(
	tx: InstallationTransaction,
	id: string,
	digest: string,
	now: number,
	readable: Readable,
	priorUnchanged?: (member: PairMember) => Promise<boolean>,
) {
	const current = await snapshot(tx, id, digest, now, readable, retryWork);
	const options: PairRetryOption[] = [];
	if (!current) return options;
	for (const member of current.work.members) {
		const reason = pairRetryReason(member);
		if (!reason || now >= (member.cutoff ?? Infinity)) continue;
		if (reason === "damaged" && !(await priorUnchanged?.(member))) continue;
		const { position } = member;
		const offer = current.option(position, member.cutoff ?? Infinity);
		if (offer) options.push({ position, reason, ...offer });
	}
	return options;
}

export async function authorizePairRetry(
	tx: InstallationTransaction,
	{ id, digest, position, signature }: PairRetryAction,
	now: number,
	readable: Readable,
	reserved?: Reserved,
	priorUnchanged?: (member: PairMember) => Promise<boolean>,
): Promise<PairRetryAuthorization | undefined> {
	if (typeof signature !== "string" || signature.length !== 64) return;
	const current = await snapshot(tx, id, digest, now, readable, retryWork, reserved);
	if (!current?.ready) return;
	const {
		work: { job, members },
		checkedAt,
	} = current;
	const member = members.find((m) => m.position === position);
	if (!member || !pairRetryReason(member) || !sameContract(signature, current.signature(position)))
		return;
	// Settlement still records billing and links. Admission rechecks the file independently.
	if (member.original && !reserved?.settling && !(await priorUnchanged?.(member))) return;
	const end = Math.min(current.end, current.sessionEnd, member.cutoff ?? Infinity);
	// Once sent, the owner session still bounds settlement. Save admission
	// independently observes the original and returned file cutoffs.
	if (reserved?.settling || now < end)
		return {
			job,
			members,
			checkedAt,
			end: reserved?.settling ? current.sessionEnd : end,
			position,
		};
}

async function againSnapshot(
	tx: InstallationTransaction,
	id: string,
	digest: string,
	now: number,
	readable: Readable,
	reserved?: Reserved,
) {
	const current = await snapshot(tx, id, digest, now, readable, completedRemovalSnapshot, reserved);
	if (!current) return;
	const { work: removal, checkedAt } = current;
	// Both positions share the next generation, even when only one can still enter Save.
	if (removal.members.some((m) => m.generation === Number.MAX_SAFE_INTEGER)) return;
	const eligible = removal.members.filter(
		(m) => m.reason !== "expired" && now < m.retryUntil && current.reachable(m.retryUntil),
	);
	const limits = eligible.map((m) => m.retryUntil);
	const last = Math.max(...limits);
	const offer = eligible.length ? current.option("both", last, Math.min(...limits)) : undefined;
	const end = Math.min(current.end, current.sessionEnd, reserved?.until ?? Infinity, last);
	return {
		grant:
			current.ready && (reserved?.settling || now < end)
				? {
						job: removal.job,
						removal,
						checkedAt,
						end: reserved?.settling ? current.sessionEnd : end,
					}
				: undefined,
		signature: current.signature("both"),
		option: offer && { positions: eligible.map((m) => m.position), ...offer },
	};
}

export async function pairAgainOption(
	tx: InstallationTransaction,
	id: string,
	digest: string,
	now: number,
	readable: Readable,
): Promise<PairAgainOption | undefined> {
	return (await againSnapshot(tx, id, digest, now, readable))?.option;
}

export async function authorizePairAgain(
	tx: InstallationTransaction,
	{ id, digest, signature }: PairAgainAction,
	now: number,
	readable: Readable,
	reserved?: Reserved,
): Promise<PairAgainAuthorization | undefined> {
	if (typeof signature !== "string" || signature.length !== 64) return;
	const current = await againSnapshot(tx, id, digest, now, readable, reserved);
	if (current?.grant && sameContract(signature, current.signature)) return current.grant;
}

export function authorizePairAction(
	tx: InstallationTransaction,
	action: PairAgainAction | PairRetryAction,
	now: number,
	readable: Readable,
	reserved?: Reserved,
	priorUnchanged?: (member: PairMember) => Promise<boolean>,
) {
	return "position" in action
		? authorizePairRetry(tx, action, now, readable, reserved, priorUnchanged)
		: authorizePairAgain(tx, action, now, readable, reserved);
}
