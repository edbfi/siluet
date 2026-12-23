import { sql } from "drizzle-orm";
import { isFresh } from "../../../../shared/providers/inventory";
import { toapisOrigin } from "../../../../shared/providers/toapis-origin";
import { DraftContractChanged } from "../../../db/draft-batch";
import { type ImageJob, skipImageSend } from "../../../db/image-job-store";
import type { Installation, InstallationTransaction } from "../../../db/installation";
import { currentSnapshot } from "../../../db/inventory-store";
import { videoClaimWindowMs } from "../../../db/poll-windows";
import { providerStore } from "../../../db/provider-store";
import { availableReviewSignerIn } from "../../../db/review-signature";
import type { Sign } from "../contracts/sealed-input";
import { validSeedancePairAgreement } from "../contracts/seedance-pair-claim";
import { standaloneSharedJob } from "../contracts/shared-video-claim";
import type { DerivedVideoRequest } from "./request";
import type { DerivedVideoRows } from "./rows";
import { issueSeedanceTextPair, seedancePairAcceptance } from "./seedance-pair-review";

type Fixture = { enabled: () => boolean; now: () => number; rows: DerivedVideoRows };
type Row = ImageJob & { dispatch_started_at: number | null };

// Only the proven-unsent fixture row can replay. No task or dispatch proof exists yet.
function matches(job: Row, binding: string, sign: Sign) {
	return (
		job.binding === binding &&
		standaloneSharedJob(job) &&
		job.state === "rejected" &&
		job.skipped === "interrupted" &&
		job.rejection === null &&
		job.task_id === null &&
		job.dispatch_started_at === null &&
		job.submission_recorded_at === job.created_at &&
		validSeedancePairAgreement(job, sign)
	);
}

async function claim(
	tx: InstallationTransaction,
	credentials: ReturnType<typeof providerStore>,
	owner: string,
	live: DerivedVideoRequest,
	fixture: Fixture,
) {
	const sign = await availableReviewSignerIn(tx);
	if (!sign) return null;
	const click = seedancePairAcceptance(sign, owner, live);
	if (!click) return null;
	const { id, binding } = click;
	const existing = sql`SELECT * FROM image_job WHERE id=${id}`;
	const prior = await tx.get<Row>(existing);
	if (prior) return matches(prior, binding, sign) ? { jobId: id, replay: true } : null;

	if (!fixture.enabled()) return null;
	const snapshot = await currentSnapshot(tx, toapisOrigin, "video");
	if (!snapshot || !Array.isArray(snapshot.models)) return null;
	const saved = await credentials.credential(
		"toapis",
		snapshot.revision,
		"toapis-video",
		"job",
		tx,
	);
	if (saved?.origin !== toapisOrigin) return null;
	const now = fixture.now();
	const context = {
		sign,
		owner,
		now,
		key: saved.key,
		access: { revision: saved.revision, snapshot },
	};
	const job = issueSeedanceTextPair(live, { ...context, rows: fixture.rows });
	if (!job) return null;

	await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,model,operation,quote,accepted_unknown,state,created_at,poll_deadline,video_terms,business_id,save_seconds,contract)
		VALUES(${id},${binding},${job.provider},${job.revision},${job.model},${job.operation},${job.quote},${job.accepted_unknown},'submitting',${now},${now + videoClaimWindowMs},${job.video_terms},${job.business_id},${job.save_seconds},${job.contract})`);
	// No transport is installed. Never leave a possibly sent job after restart.
	await skipImageSend(tx, id, "interrupted", now, null, null);
	const stored = await tx.get<Row>(existing);
	const end = fixture.now();
	if (
		!stored ||
		!matches(stored, binding, sign) ||
		!fixture.enabled() ||
		!Number.isSafeInteger(end) ||
		end < now ||
		!isFresh(snapshot.checkedAt, end) ||
		issueSeedanceTextPair(live, { ...context, rows: fixture.rows })?.contract !== stored.contract
	)
		throw new DraftContractChanged();
	return { jobId: id, replay: false };
}

/** Direct offline qualification only. No public Queue, archive, or send path calls this. */
export async function claimOfflineSeedancePair(
	installation: Installation,
	owner: string,
	input: DerivedVideoRequest,
	fixture: Fixture,
) {
	const live = structuredClone(input);
	const credentials = providerStore(installation);
	try {
		return await installation.use((db) =>
			db.transaction((tx) => claim(tx, credentials, owner, live, fixture), {
				behavior: "immediate",
			}),
		);
	} catch (error) {
		if (error instanceof DraftContractChanged) return null;
		throw error;
	}
}
