import { sql } from "drizzle-orm";
import { isFresh } from "../../shared/providers/inventory";
import { toapisOrigin } from "../../shared/providers/toapis-origin";
import { isTaskId, type Submission } from "../providers/image-job";
import { acknowledgePair, validPairClaim } from "../services/queue/contracts/happywan-pair-claim";
import {
	pendingSeedancePair,
	seedanceTaskContract,
	validSeedancePairAgreement,
} from "../services/queue/contracts/seedance-pair-claim";
import { sameContract } from "../services/queue/review-signature";
import type { VideoTarget } from "../services/queue/video";
import type { ImageJob } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import { currentSnapshot, type InventorySnapshot } from "./inventory-store";
import type { providerStore } from "./provider-store";
import { availableReviewSignerIn } from "./review-signature";

export type PairDispatch = {
	readonly started: number;
	latest: number;
	checkedAt?: number;
	readonly key: string;
	readonly target: Extract<VideoTarget, { provider: "toapis" }>;
	readonly proof?: string;
	readonly enabled: () => boolean;
};
type Reserved = ImageJob & { dispatch_started_at: number | null };

// A Seedance fixture can settle only the exact submission it handed off.
// It cannot use the HappyWan send or status paths.
export type PairSubmission =
	PairDispatch | { started: number; latest: number; seedanceProof: string };

export function validPairTime(pair: PairSubmission, time: number) {
	return Number.isSafeInteger(time) && time >= pair.latest;
}

export async function pairAllowed(
	tx: InstallationTransaction,
	id: string,
	pair: PairDispatch,
	started: number | null,
	now: number,
) {
	const job = await tx.get<Reserved>(sql`SELECT * FROM image_job WHERE id=${id}`);
	if (
		!job ||
		job.dispatch_started_at !== started ||
		!Number.isSafeInteger(pair.started) ||
		pair.started < job.created_at ||
		!validPairTime(pair, now)
	)
		return false;
	const sign = await availableReviewSignerIn(tx);
	if (!sign || !validPairClaim(job, sign, pair)) return false;
	// Before marking the job, check only the signed intent. The check after
	// the write retires an intact, withdrawn request as proven unsent.
	if (started === null) return true;
	const checkedAt = await pairListing(tx, job, now);
	if (checkedAt === null) return false;
	pair.latest = now;
	pair.checkedAt = checkedAt;
	return pair.enabled();
}

// A started body can finish after the snapshot ages. Still require
// the original revision, successful snapshot and exact listed model.
export async function pairListing(
	tx: Pick<InstallationTransaction, "get">,
	job: ImageJob,
	now: number,
	purpose: "retrieve" | "commit" = "retrieve",
) {
	return listedAt(await currentSnapshot(tx, toapisOrigin, "video"), job, now, "happywan", purpose);
}

// For a previously authenticated Seedance agreement on this connection.
export async function seedanceListing(
	tx: InstallationTransaction,
	credentials: ReturnType<typeof providerStore>,
	job: ImageJob,
	now: number,
	purpose: "retrieve" | "commit" = "retrieve",
) {
	const snapshot = await currentSnapshot(tx, toapisOrigin, "video");
	const checkedAt = listedAt(snapshot, job, now, job.model, purpose);
	if (checkedAt === null) return null;
	const saved = await credentials.credential("toapis", job.revision, "toapis-video", "job", tx);
	return saved?.origin === toapisOrigin ? checkedAt : null;
}

/** The listing rule alone, for a caller that has already read the snapshot. */
export function listedAt(
	snapshot: InventorySnapshot | null,
	job: Pick<ImageJob, "revision">,
	now: number,
	model: string,
	purpose: "retrieve" | "commit" = "retrieve",
) {
	if (
		!snapshot ||
		snapshot.revision !== job.revision ||
		snapshot.outcome !== "succeeded" ||
		!Array.isArray(snapshot.models) ||
		!snapshot.models.includes(model)
	)
		return null;
	const { checkedAt } = snapshot;
	if (!Number.isSafeInteger(checkedAt) || checkedAt < 0 || checkedAt > now) return null;
	return purpose === "commit" || isFresh(checkedAt, now) ? checkedAt : null;
}

// An intact claim can still take its receipt if the key or fixture was
// withdrawn after handoff. This grants no read or delivery authority.
export async function pairReceipt(
	tx: InstallationTransaction,
	job: Reserved,
	pair: PairSubmission,
	reply: Submission,
	now: number,
) {
	const sign = await availableReviewSignerIn(tx);
	if (!sign || job.dispatch_started_at !== pair.started) return null;
	// A clock rollback blocks recording a receipt, but cannot hide a verified conflict.
	if (!validPairTime(pair, now) && !("seedanceProof" in pair && job.task_id !== null)) return null;
	if ("seedanceProof" in pair) {
		if (
			!job.contract ||
			pair.started !== job.created_at ||
			pair.latest < pair.started ||
			!Number.isSafeInteger(pair.latest) ||
			typeof pair.seedanceProof !== "string"
		)
			return null;
		const handedOff = (contract: string) =>
			sameContract(
				pair.seedanceProof,
				sign("seedance-pair-handoff-v1", job.id, contract, pair.latest),
			);
		// A lookup can win the race with this POST. Preserve its sealed task and
		// settlement, but stop provider work if the authenticated receipt disagrees.
		if (job.task_id !== null) {
			if (
				job.video_observation_id &&
				(reply.kind === "rejected" ||
					(reply.kind === "accepted" && isTaskId(reply.taskId) && reply.taskId !== job.task_id)) &&
				validSeedancePairAgreement(job, sign, "handoff")
			) {
				const { taskSeal: _, ...original } = JSON.parse(job.contract);
				if (handedOff(JSON.stringify(original))) {
					await tx.run(sql`UPDATE image_job SET pause_reason='unknown-status'
						WHERE id=${job.id} AND pause_reason IS NOT 'private-task-id'
						AND pause_reason IS NOT 'credential-changed' AND pause_reason IS NOT 'authorization'`);
				}
			}
			return null;
		}
		if (!pendingSeedancePair(job, sign, "receipt") || !handedOff(job.contract)) return null;
		if (reply.kind !== "accepted") return {};
		if (!isTaskId(reply.taskId)) return null;
		return { contract: seedanceTaskContract(job.contract, sign, reply.taskId, now) };
	}
	if (!validPairClaim(job, sign, pair, "receipt")) return null;
	if (reply.kind !== "accepted") return {};
	const contract = acknowledgePair(job, sign, reply.taskId, now);
	return contract ? { contract } : null;
}
