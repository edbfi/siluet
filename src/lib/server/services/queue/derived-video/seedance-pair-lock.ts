import { sql } from "drizzle-orm";
import { isFresh } from "../../../../shared/providers/inventory";
import { toapisOrigin } from "../../../../shared/providers/toapis-origin";
import { DraftContractChanged } from "../../../db/draft-batch";
import { type ImageJob, imageJobStore, skipImageSend } from "../../../db/image-job-store";
import type { Installation, InstallationTransaction } from "../../../db/installation";
import { currentSnapshot } from "../../../db/inventory-store";
import { videoClaimWindowMs } from "../../../db/poll-windows";
import { providerStore } from "../../../db/provider-store";
import { availableReviewSignerIn } from "../../../db/review-signature";
import { submitTimeoutMs } from "../../../providers/image-job";
import { submitOfflineSeedancePair } from "../../../providers/toapis/video";
import { pollCadence } from "../../jobs/providers/cadence";
import type { Sign } from "../contracts/sealed-input";
import { pendingSeedancePair, validSeedancePairAgreement } from "../contracts/seedance-pair-claim";
import { standaloneSharedJob } from "../contracts/shared-video-claim";
import { createSubmitGate } from "../submit-gate";
import type { DerivedVideoRequest } from "./request";
import type { DerivedVideoRows } from "./rows";
import {
	issueSeedanceTextPair,
	prepareSeedanceTextPair,
	seedancePairAcceptance,
} from "./seedance-pair-review";

type Sender = { enabled: () => boolean; respond: (body: string) => Response | Promise<Response> };
type Fixture = { enabled: () => boolean; now: () => number; rows: DerivedVideoRows; send?: Sender };
type Reader = Pick<InstallationTransaction, "get">;
type Credentials = ReturnType<typeof providerStore>;
type Row = ImageJob & { dispatch_started_at: number | null };

// Replay returns the original job without resending only for states this trial can write.
function matches(job: Row, binding: string, sign: Sign) {
	if (
		job.binding !== binding ||
		!standaloneSharedJob(job) ||
		!validSeedancePairAgreement(job, sign)
	)
		return false;
	const { state, task_id: task, submission_recorded_at: recorded } = job;
	if (job.throttle !== 0 && (state !== "unknown" || recorded === null)) return false;
	if (job.dispatch_started_at === null)
		return (
			state === "rejected" &&
			job.skipped === "interrupted" &&
			job.rejection === null &&
			task === null &&
			recorded === job.created_at
		);
	if (job.dispatch_started_at !== job.created_at) return false;
	if (recorded !== null && (!Number.isSafeInteger(recorded) || recorded < job.created_at))
		return false;
	if (state === "rejected")
		return (
			task === null && recorded !== null && (job.skipped === null) !== (job.rejection === null)
		);
	if (job.skipped !== null || job.rejection !== null) return false;
	if (task !== null) return ["waiting", "running", "completed", "failed"].includes(state);
	return state === "unknown" || (state === "submitting" && recorded === null);
}

async function currentAccess(tx: Reader, credentials: Credentials) {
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
	return { key: saved.key, access: { revision: saved.revision, snapshot } };
}

async function claim(
	tx: InstallationTransaction,
	credentials: Credentials,
	owner: string,
	live: DerivedVideoRequest,
	fixture: Fixture,
	send: Sender | undefined,
) {
	const sign = await availableReviewSignerIn(tx);
	if (!sign) return null;
	const click = seedancePairAcceptance(sign, owner, live);
	if (!click) return null;
	const { id, binding } = click;
	const existing = sql`SELECT * FROM image_job WHERE id=${id}`;
	const prior = await tx.get<Row>(existing);
	if (prior) return matches(prior, binding, sign) ? { jobId: id, replay: true as const } : null;

	if (!fixture.enabled() || (send && !send.enabled())) return null;
	const authority = await currentAccess(tx, credentials);
	if (!authority) return null;
	const now = fixture.now();
	const context = { sign, owner, now, ...authority };
	const job = issueSeedanceTextPair(live, { ...context, rows: fixture.rows });
	if (!job) return null;

	await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,model,operation,quote,accepted_unknown,state,created_at,poll_deadline,video_terms,business_id,save_seconds,contract,dispatch_started_at)
		VALUES(${id},${binding},${job.provider},${job.revision},${job.model},${job.operation},${job.quote},${job.accepted_unknown},'submitting',${now},${now + videoClaimWindowMs},${job.video_terms},${job.business_id},${job.save_seconds},${job.contract},${send ? now : null})`);
	// Only the winning transaction starts the fixture dispatch. With no transport,
	// persist a proven interruption before releasing the lock.
	if (!send) await skipImageSend(tx, id, "interrupted", now, null, null);
	const stored = await tx.get<Row>(existing);
	const end = fixture.now();
	if (
		!stored ||
		!matches(stored, binding, sign) ||
		(send && (stored.state !== "submitting" || !send.enabled())) ||
		!fixture.enabled() ||
		!Number.isSafeInteger(end) ||
		end < now ||
		!isFresh(authority.access.snapshot.checkedAt, end) ||
		issueSeedanceTextPair(live, { ...context, rows: fixture.rows })?.contract !== stored.contract
	)
		throw new DraftContractChanged();
	return {
		jobId: id,
		replay: false as const,
		started: now,
		checked: end,
		contract: job.contract,
		binding,
	};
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
	const send = fixture.send;
	try {
		const accepted = await installation.use((db) =>
			db.transaction((tx) => claim(tx, credentials, owner, live, fixture, send), {
				behavior: "immediate",
			}),
		);
		if (!accepted || accepted.replay) return accepted;
		if (send) await dispatch(installation, credentials, owner, live, fixture, send, accepted);
		return { jobId: accepted.jobId, replay: false };
	} catch (error) {
		if (error instanceof DraftContractChanged) return null;
		throw error;
	}
}

// A replay never receives this authority. There is no provider transport or background runner.
async function dispatch(
	installation: Installation,
	credentials: Credentials,
	owner: string,
	live: DerivedVideoRequest,
	fixture: Fixture,
	send: Sender,
	accepted: { jobId: string; started: number; checked: number; contract: string; binding: string },
) {
	const { jobId: id, started, contract, binding } = accepted;
	let latest = accepted.checked;
	const deadline = started + submitTimeoutMs;
	const enabled = () => fixture.enabled() && fixture.send === send && send.enabled();
	async function check(tx: Reader, time: number) {
		if (!enabled() || !Number.isSafeInteger(time) || time < latest) return null;
		latest = time;
		const row = await tx.get<Row>(sql`SELECT * FROM image_job WHERE id=${id}`);
		const sign = await availableReviewSignerIn(tx);
		if (
			!sign ||
			!row ||
			row.binding !== binding ||
			row.contract !== contract ||
			row.dispatch_started_at !== started ||
			!pendingSeedancePair(row, sign)
		)
			return null;
		const authority = await currentAccess(tx, credentials);
		if (!authority) return null;
		return { sign, ...authority };
	}
	function prepare(authority: Awaited<ReturnType<typeof check>>, time: number) {
		if (
			!authority ||
			!enabled() ||
			!Number.isSafeInteger(time) ||
			time < latest ||
			!isFresh(authority.access.snapshot.checkedAt, time)
		)
			return null;
		// Recreate the sealed agreement at claim time, after the last clock and switch checks.
		const current = prepareSeedanceTextPair(live, {
			...authority,
			owner,
			now: started,
			rows: fixture.rows,
		});
		if (current?.job.contract !== contract) return null;
		return { ...current, sign: authority.sign };
	}
	const gate = createSubmitGate(installation, fixture.now, Math.random);
	let seedanceProof = "";
	let replyTime = started;
	const outcome = await gate(
		"toapis",
		deadline,
		1,
		() => {
			throw Error("Missing offline pair handoff");
		},
		{
			allowed: async (tx, time) => !!prepare(await check(tx, time), time),
			blocked: (tx, reason, until) => skipImageSend(tx, id, reason, latest, until, started),
			offlineHandoff: {
				async verified(db, maySend) {
					const authority = await check(db, fixture.now());
					const time = fixture.now();
					const ready = prepare(authority, time);
					if (!ready || time >= deadline || !maySend(time)) return null;
					latest = time;
					seedanceProof = ready.sign("seedance-pair-handoff-v1", id, contract, time);
					const { body, job } = ready;
					return { time, receipt: submitOfflineSeedancePair(body, job.business_id, send.respond) };
				},
				finish(time) {
					// Preserve the provider hold from the last trusted time, but refuse a bad receipt clock.
					replyTime = time;
					return Number.isSafeInteger(time) && time >= latest ? time : latest;
				},
			},
		},
	);
	if ("blocked" in outcome) return;
	await imageJobStore(installation).recordSubmission(
		id,
		outcome.result,
		replyTime,
		pollCadence.toapis.initial,
		outcome.retryAt,
		undefined,
		undefined,
		{ started, latest, seedanceProof },
	);
}
