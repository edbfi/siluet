import { sql } from "drizzle-orm";
import type { HistoryPhase } from "../../../shared/jobs/history";
import { type ImageJob, isReadPaused } from "../../db/image-job-store";
import type { StudioDatabase } from "../../db/installation";
import { pairBound } from "../../db/job-overview";
import { pairBatchLimit, settledPairBatch } from "../../db/pair-batch";
import { availableReviewSignerIn } from "../../db/review-signature";
import { preparePairMember } from "../gallery/pair-detail";
import { validPairClaim } from "../queue/contracts/happywan-pair-claim";
import { isSharedOriginal } from "../queue/review-signature";
import { type PairPolling, pairDetail, type Readable } from "./job-snapshot";
import { type PairGuidance, pairCycle, pairNote } from "./pair-guidance";
import { saveExpired } from "./result-window";

/** How every list counts and filters one authenticated pair. */
export type PairFact = {
	phase: HistoryPhase;
	active: boolean;
	attention: boolean;
	saved: boolean;
	/** The timer, key, model list or clock can change this without a write to the job. */
	live: boolean;
	resumeAt: number | null;
};
type Work = Parameters<typeof preparePairMember>[0];

function fact(phase: HistoryPhase, more: Partial<PairFact> = {}): PairFact {
	const active = phase === "submitting" || phase === "tracking" || phase === "saving";
	const attention = phase === "paused" || phase === "partly saved" || phase === "failed";
	return { phase, active, attention, saved: false, live: true, resumeAt: null, ...more };
}

function checkFact(job: ImageJob, access: PairGuidance) {
	const { tracking, checksResumeAt } = pairCycle(job, access, pairNote(job.pause_reason));
	switch (tracking) {
		case "automatic":
			return fact("tracking");
		case "resting":
			return fact("resting", { resumeAt: checksResumeAt });
		case "manual":
			return fact("manual");
		// Nothing happens before the cutoff unless the owner acts.
		case "unscheduled":
			return fact("manual", { attention: true });
		default:
			return fact("paused");
	}
}

async function fileFact(work: Work, now: number, readable: () => Promise<boolean>) {
	const video = preparePairMember(work, 1, now);
	const frame = preparePairMember(work, 2, now);
	if (!video || !frame) return;
	const files = [video.job, frame.job];
	const count = (...states: string[]) => files.filter((f) => states.includes(f.status)).length;
	const replacing = (step: "active" | "queued") =>
		files.some((f) => f.status === "damaged" && f.replacement === step);
	// An unsupported original is still saved, as in the ordinary lists.
	const saved = count("verified", "unsupported", "verifying");
	if (count("active", "verifying") || replacing("active"))
		return fact("saving", { saved: saved > 0 });
	if ((count("queued") || replacing("queued")) && !saveExpired(work.job, now)) {
		const waiting = !isReadPaused(work.job.pause_reason) && (await readable());
		return fact(waiting ? "saving" : "paused", { saved: saved > 0 });
	}
	return fact(saved === 2 ? "saved" : saved ? "partly saved" : "failed", {
		saved: saved > 0,
		attention: count("verified") < 2,
		live: false,
	});
}

/**
 * The one rule behind the overview filters, group counts and Activity. It reads what the job's
 * own page reads. A pair it cannot authenticate has no file fact, and an active one is paused.
 */
export async function pairFacts(
	db: Pick<StudioDatabase, "all" | "get">,
	ids: readonly string[],
	readable: Readable,
	now: number,
	polling: PairPolling,
) {
	const facts = new Map<string, PairFact>();
	if (!ids.length) return facts;
	const jobs = (
		await db.all<ImageJob>(sql`SELECT * FROM image_job
			WHERE id IN (SELECT value FROM json_each(${JSON.stringify(ids)})) AND ${pairBound}`)
	).filter((job) => isSharedOriginal(job.id));
	const sign = await availableReviewSignerIn(db);
	for (const job of jobs) {
		if (job.state === "submitting") {
			if (sign && validPairClaim(job, sign)) facts.set(job.id, fact("submitting"));
		} else if (job.task_id && (job.state === "waiting" || job.state === "running"))
			facts.set(job.id, checkFact(job, await pairDetail(db, job, readable, now, polling)));
	}
	const completed = jobs.filter((job) => job.state === "completed").map((job) => job.id);
	for (let i = 0; i < completed.length; i += pairBatchLimit) {
		const batch = completed.slice(i, i + pairBatchLimit);
		// Backoff can leave a due time in the future.
		for (const [id, work] of await settledPairBatch(db, batch, Number.MAX_SAFE_INTEGER)) {
			const usable = async () =>
				readable(work.job) && (await polling.readable(work.job, db).catch(() => false));
			const files = await fileFact(work, now, usable);
			if (files) facts.set(id, files);
		}
	}
	return facts;
}

/** Pairs that Activity shows as running, and those whose submission or task ended after `since`. */
export async function pairActivity(
	db: Pick<StudioDatabase, "all" | "get">,
	since: number,
	readable: Readable,
	now: number,
	polling: PairPolling,
) {
	const open = await db.all<{ id: string }>(sql`
		SELECT id FROM image_job INDEXED BY image_job_activity WHERE state='submitting' AND ${pairBound}
		UNION SELECT id FROM image_job INDEXED BY image_job_tracking
			WHERE provider='toapis' AND state IN ('waiting','running') AND ${pairBound}
		UNION SELECT job_id AS id FROM gallery_pair_member WHERE outcome IN ('pending','captured','damaged')`);
	const facts = await pairFacts(
		db,
		open.map((row) => row.id),
		readable,
		now,
		polling,
	);
	const endings =
		await db.all<ImageJob>(sql`SELECT * FROM image_job INDEXED BY image_job_phase_changed
		WHERE phase_changed_at>${since} AND state IN ('failed','rejected','unknown') AND ${pairBound}`);
	const sign = endings.length ? await availableReviewSignerIn(db) : undefined;
	return {
		active: [...facts].filter(([, { active }]) => active).map(([id]) => id),
		ended: endings.filter((job) => sign && validPairClaim(job, sign)).map((job) => job.id),
	};
}
export type PairActivity = Awaited<ReturnType<typeof pairActivity>>;
