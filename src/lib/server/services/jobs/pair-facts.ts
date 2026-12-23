import { sql } from "drizzle-orm";
import type { HistoryPhase } from "../../../shared/jobs/history";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { type ImageJob, isReadPaused, unpausedSql } from "../../db/image-job-store";
import type { Installation, StudioDatabase } from "../../db/installation";
import { pairBound } from "../../db/job-overview";
import { pairBatchLimit, settledPairBatch } from "../../db/pair-batch";
import { listedAt } from "../../db/pair-dispatch";
import { type PairLookups, pairLookups } from "../../db/pair-status";
import { pairMemberInTime, resultEnd } from "../../db/set-retry";
import { statusCycle } from "../../db/status-cycle";
import { checkPairMember, currentPairFile, preparePairMember } from "../gallery/pair-detail";
import { validPairClaim } from "../queue/contracts/happywan-pair-claim";
import { isSharedOriginal } from "../queue/review-signature";
import { type PairPolling, pairDetail, type Readable } from "./job-snapshot";
import { closedNoteSql, type PairGuidance, pairCycle, pairNote } from "./pair-guidance";
import { resultExpiresAt } from "./result-window";

/** How every list counts and filters one authenticated pair. */
export type PairFact = {
	phase: HistoryPhase;
	active: boolean;
	attention: boolean;
	saved: boolean;
	resumeAt: number | null;
	/**
	 * When a cached filter must look again although nothing was written: on every read for an
	 * armed check, whose timer lives in memory. Null waits for a write, a changed key or model
	 * list, or a file that changed on disk.
	 */
	recheckAt: number | null;
};
type Db = Pick<StudioDatabase, "all" | "get">;
type Work = Parameters<typeof preparePairMember>[0];

/** A timer can stop, or a key or file read fail, without a write. Notice within this time. */
const recheckMs = 60_000;
/** Files checked on disk per filtered read, beyond those of the groups it returns. */
const probeLimit = 256;

function fact(phase: HistoryPhase, more: Partial<PairFact> = {}): PairFact {
	const active = phase === "submitting" || phase === "tracking" || phase === "saving";
	const attention = phase === "paused" || phase === "partly saved" || phase === "failed";
	return { phase, active, attention, saved: false, resumeAt: null, recheckAt: null, ...more };
}

function checkFact(job: ImageJob, access: PairGuidance, now: number, keyed: boolean) {
	const { tracking, checksResumeAt } = pairCycle(job, access, pairNote(job.pause_reason));
	const recheckAt = now + recheckMs;
	switch (tracking) {
		case "automatic":
			return fact("tracking", { recheckAt: 0 });
		case "resting":
			return fact("resting", {
				resumeAt: checksResumeAt,
				recheckAt: Math.min(checksResumeAt ?? recheckAt, recheckAt),
			});
		case "manual":
			// Refresh still needs the model list, so the page asks for attention once it goes stale.
			return fact("manual", {
				recheckAt: access.kind === "ready" ? access.checkedAt + inventoryFreshMs : null,
			});
		// Nothing happens before the cutoff unless the owner acts.
		case "unscheduled":
			return fact("manual", { attention: true, recheckAt });
		default: {
			// A saved key that could not be read just now may be readable again.
			if (keyed && access.kind === "key") return fact("paused", { recheckAt });
			// A record from a later clock hides the pair until that time.
			const updated = job.updated_at ?? 0;
			return fact("paused", updated > now ? { recheckAt: updated } : {});
		}
	}
}

/** One read of any number of pairs. Each fact, the key, signer, listing and gate are read once. */
export async function pairReader(
	db: Db,
	installation: Pick<Installation, "directory">,
	readable: Readable,
	now: number,
	polling: PairPolling,
) {
	const shared: PairLookups = await pairLookups(db, now);
	const { sign, snapshot } = shared;
	const facts = new Map<string, PairFact | undefined>();
	// A pair's key depends only on its credential revision.
	const keys = new Map<number, Promise<boolean>>();
	const once: PairPolling = {
		...polling,
		readable(job) {
			let key = keys.get(job.revision);
			if (!key) {
				key = polling.readable(job, db);
				keys.set(job.revision, key);
			}
			return key;
		},
	};

	// The same rules as pairAuthority and the claim in pairStaging, which decide the transfer.
	async function queued(
		work: Work,
		positions: (1 | 2)[],
		{ saved, recheckAt }: Pick<PairFact, "saved" | "recheckAt">,
	) {
		const { job, members } = work;
		const end = resultExpiresAt(job) ?? 0;
		const cutoffs = members
			.filter((m) => positions.includes(m.position))
			.map((m) => Math.min(m.cutoff ?? Infinity, end))
			.filter((cutoff) => now < cutoff);
		if (!cutoffs.length) return;
		const checkedAt = listedAt(snapshot, job, now, "happywan");
		const updated = job.updated_at ?? 0;
		const eligible =
			checkedAt !== null && updated <= now && !isReadPaused(job.pause_reason) && readable(job);
		const allowed = eligible && (await once.readable(job, db).catch(() => false));
		return fact(allowed ? "saving" : "paused", {
			saved,
			recheckAt: Math.min(
				...cutoffs,
				recheckAt ?? Infinity,
				eligible && !allowed ? now + recheckMs : Infinity,
				checkedAt === null ? Infinity : checkedAt + inventoryFreshMs,
				updated > now ? updated : Infinity,
			),
		});
	}

	async function fileFact(work: Work) {
		const video = preparePairMember(work, 1, now);
		const frame = preparePairMember(work, 2, now);
		if (!video || !frame) return;
		// A running replacement carries on if the damaged file it replaces is lost.
		const replacing = [video.job, frame.job].some(
			(f) => f.status === "damaged" && f.replacement === "active",
		);
		await checkPairMember(installation, video);
		await checkPairMember(installation, frame);
		const files = [video.job, frame.job];
		const count = (...states: string[]) => files.filter((f) => states.includes(f.status)).length;
		// An unsupported original is still saved, as in the ordinary lists.
		const stored = count("verified", "unsupported", "verifying");
		const saved = stored > 0;
		// The file may be back before anything is written.
		const recheckAt = count("changed", "unchecked") ? now + recheckMs : null;
		if (replacing || count("active", "verifying")) return fact("saving", { saved, recheckAt });
		const waiting = await queued(
			work,
			files
				.filter(
					(f) => f.status === "queued" || (f.status === "damaged" && f.replacement === "queued"),
				)
				.map((f) => f.position),
			{ saved, recheckAt },
		);
		return (
			waiting ??
			fact(stored === 2 ? "saved" : saved ? "partly saved" : "failed", {
				saved,
				attention: count("verified") < 2,
				recheckAt,
			})
		);
	}

	/**
	 * The one rule behind the overview filters, group counts and Activity. It reads what the job's
	 * own page reads. A pair it cannot authenticate has no file fact, and an active one is paused.
	 */
	async function read(ids: readonly string[]) {
		const missing = ids.filter((id) => !facts.has(id));
		for (const id of missing) facts.set(id, undefined);
		const jobs = missing.length
			? (
					await db.all<ImageJob>(sql`SELECT * FROM image_job
						WHERE id IN (SELECT value FROM json_each(${JSON.stringify(missing)})) AND ${pairBound}`)
				).filter((job) => isSharedOriginal(job.id))
			: [];
		for (const job of jobs) {
			if (job.state === "submitting") {
				if (sign && validPairClaim(job, sign)) facts.set(job.id, fact("submitting"));
			} else if (job.task_id && (job.state === "waiting" || job.state === "running"))
				facts.set(
					job.id,
					checkFact(
						job,
						await pairDetail(db, job, readable, now, once, shared),
						now,
						readable(job),
					),
				);
		}
		const completed = jobs.filter((job) => job.state === "completed").map((job) => job.id);
		for (let i = 0; i < completed.length; i += pairBatchLimit) {
			const batch = completed.slice(i, i + pairBatchLimit);
			// Backoff can leave a due time in the future.
			for (const [id, work] of await settledPairBatch(db, batch, Number.MAX_SAFE_INTEGER, sign))
				facts.set(id, await fileFact(work));
		}
		const found = new Map<string, PairFact>();
		for (const id of ids) {
			const known = facts.get(id);
			if (known) found.set(id, known);
		}
		return found;
	}
	return {
		read,
		sign,
		listing: JSON.stringify(snapshot),
		/** Whether the listing and the saved key still match a job's credential revision. */
		listed: (job: Pick<ImageJob, "revision">) =>
			listedAt(snapshot, job, now, "happywan") !== null &&
			readable({ ...job, provider: "toapis", model: "happywan", video_terms: "" }),
	};
}

/** Remember which files were gone, so that a filter can notice a change without a write. */
export function pairFileProbe(installation: Pick<Installation, "directory">, limit = probeLimit) {
	const gone = new Set<string>();
	let after = "";
	/** Check the next files in turn. Returns the jobs with a file that disappeared or came back. */
	return async (db: Db) => {
		const rows = await db.all<{
			job_id: string;
			revision: string;
			size: number;
			file_identity: string;
		}>(sql`SELECT job_id,revision,size,file_identity FROM gallery_original o
			WHERE revision>${after} AND candidate=0 AND available=1
			AND EXISTS (SELECT 1 FROM gallery_pair_member WHERE job_id=o.job_id AND position=o.position)
			ORDER BY revision LIMIT ${limit}`);
		after = rows.length === limit ? rows[limit - 1].revision : "";
		const changed = await Promise.all(
			rows.map(async (file) => {
				const present = await currentPairFile(installation, file).catch(() => false);
				if (present !== gone.has(file.revision)) return;
				if (present) gone.delete(file.revision);
				else gone.add(file.revision);
				return file.job_id;
			}),
		);
		return changed.filter((id) => id !== undefined);
	};
}

/** Pairs that Activity shows as running, and those whose submission or task ended after `since`. */
export async function pairActivity(
	db: Db,
	installation: Pick<Installation, "directory">,
	since: number,
	readable: Readable,
	now: number,
	polling: PairPolling,
) {
	const { read, sign, listed } = await pairReader(db, installation, readable, now, polling);
	// Leave out work that is over, held or paused before authenticating anything.
	const checks = await db.all<{ id: string; state: string }>(sql`
		SELECT id,state FROM image_job INDEXED BY image_job_activity WHERE state='submitting' AND ${pairBound}
		UNION SELECT id,state FROM image_job INDEXED BY image_job_tracking
			WHERE provider='toapis' AND submission_recorded_at>${now - statusCycle.endMs.toapis}
			AND state IN ('waiting','running') AND ${pairBound} AND ${resultEnd}>${now}
			AND (${unpausedSql} OR ${closedNoteSql})`);
	// This walks every pair member. With 50,000 settled pairs the whole read took under 10 ms longer.
	const files = await db.all<{ id: string; revision: number; local: number }>(sql`
		SELECT m.job_id AS id,image_job.revision,(m.outcome='captured' OR m.attempt IS NOT NULL
			OR EXISTS (SELECT 1 FROM gallery_original WHERE job_id=m.job_id AND position=m.position AND candidate=1)) AS local
		FROM gallery_pair_member m CROSS JOIN image_job ON image_job.id=m.job_id
		WHERE m.outcome IN ('pending','captured','damaged') AND image_job.save_hold IS NULL
		AND (local OR ((m.due IS NOT NULL OR json_type(m.details,'$.retirement') IS NOT NULL)
				AND ${unpausedSql} AND ${resultEnd}>${now}
				AND ${pairMemberInTime(now)}))`);
	const facts = await read([
		// Without a timer or a request in flight, no check is armed.
		...checks
			.filter(({ id, state }) => state === "submitting" || polling.state(id, now) !== null)
			.map(({ id }) => id),
		// A transfer or check under way may still finish. A waiting file needs its key and listing.
		...files.filter((file) => file.local || listed(file)).map(({ id }) => id),
	]);
	const endings =
		await db.all<ImageJob>(sql`SELECT * FROM image_job INDEXED BY image_job_phase_changed
		WHERE phase_changed_at>${since} AND state IN ('failed','rejected','unknown') AND ${pairBound}`);
	return {
		active: [...facts].filter(([, { active }]) => active).map(([id]) => id),
		ended: endings.filter((job) => sign && validPairClaim(job, sign)).map((job) => job.id),
	};
}
export type PairActivity = {
	enabled: () => boolean;
	read: (db: Db, since: number, readable: Readable, now: number) => ReturnType<typeof pairActivity>;
};
