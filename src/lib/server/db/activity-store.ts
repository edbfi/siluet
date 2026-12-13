import { type SQL, sql } from "drizzle-orm";
import type { RecentPhase, SaveFailure } from "../../shared/activity/activity";
import type { ProviderId } from "../../shared/providers/connections";
import type { FilePhase } from "./file-attempt";
import { waitingUploadCounts } from "./file-line-position";
import {
	currentCredential,
	type JobCredentialScope,
	type JobState,
	pollDeadlineSql,
	unpausedSql,
	videoJobSql,
} from "./image-job-store";
import type { Installation } from "./installation";
import { readsInSpanSql, statusCycle } from "./status-cycle";

/** An unclaimed Save whose links have not expired: AutoSave runs it only if it can read the key. */
const waitingSave = (
	now: number,
) => sql`image_job.state='completed' AND image_job.save_attempt IS NULL
	AND (image_job.expires_at IS NULL OR image_job.expires_at>${now})`;
/** The credential scope AutoSave's readability check reads: `isVideoJob` needs only the flag. */
type Scope = Pick<JobCredentialScope, "provider" | "revision" | "model"> & { video: 0 | 1 };
const scopeSql = (scope: Scope) => sql`(image_job.provider=${scope.provider}
	AND image_job.revision=${scope.revision} AND image_job.model=${scope.model}
	AND ${videoJobSql}=${scope.video})`;
/** Leaves out the jobs in an `unreadable` scope. */
const readableSql = (unreadable: readonly Scope[]) =>
	unreadable.length ? sql` AND NOT (${sql.join(unreadable.map(scopeSql), sql` OR `)})` : sql``;
/**
 * Untracked work that may be active, as the `image_job_activity` index holds it: a submission, or
 * a completed job whose Save is pending, claimed or in backoff. The index keeps the poll off the
 * finished history. Of these, a waiting Save that AutoSave skips is not active: its reads are
 * paused, its key is no longer current, or its scope is among the `unreadable` ones.
 */
const untracked = (now: number, unreadable: readonly Scope[]) => sql`(image_job.state='submitting'
	OR (image_job.state='completed' AND image_job.save_hold IS NULL
		AND (image_job.save_due IS NOT NULL OR image_job.save_attempt IS NOT NULL)))
	AND (image_job.state<>'completed' OR image_job.save_attempt IS NOT NULL
		OR (image_job.expires_at IS NOT NULL AND image_job.expires_at<=${now})
		OR (${unpausedSql} AND ${currentCredential}${readableSql(unreadable)}))`;
/**
 * Tracked jobs, one provider at a time from the `image_job_tracking` index: only those
 * acknowledged within the provider's retention are read, so jobs past it cost the poll nothing.
 * Of these, a paused, resting or manual job is not active. As on Jobs, a job whose next read
 * falls past its open span rests, and one in an `unreadable` scope is paused.
 */
const tracked = (now: number, unreadable: readonly Scope[]) =>
	(Object.keys(statusCycle.endMs) as ProviderId[]).map(
		(provider) => sql`image_job.state IN ('waiting','running') AND image_job.provider=${provider}
			AND image_job.submission_recorded_at>${now - statusCycle.endMs[provider]}
			AND ${unpausedSql} AND ${readsInSpanSql(pollDeadlineSql, now)}${readableSql(unreadable)}`,
	);
/** The active jobs' `columns`, by index: the planner keeps a partial index only when told to. */
const active = (now: number, unreadable: readonly Scope[], columns: SQL) =>
	sql.join(
		[
			sql`SELECT ${columns} FROM image_job INDEXED BY image_job_activity WHERE ${untracked(now, unreadable)}`,
			...tracked(now, unreadable).map(
				(where) =>
					sql`SELECT ${columns} FROM image_job INDEXED BY image_job_tracking WHERE ${where}`,
			),
		],
		sql` UNION ALL `,
	);
/**
 * A dispatch can wait for its first send, for another request's first send, or for retry evidence
 * or backoff without an active attempt. Use the same remaining-work rules as batch-dispatch.ts.
 * Use existence checks into this dispatch's bounded set of attempts via image_attempt.
 * A correlated count is rewritten by Turso 0.8.4 as a scan of attempts across dispatches.
 */
const pendingDispatches = (now: number) => sql`SELECT id, provider, model, NULL,
	'submitting', NULL, 0, created_at, created_at, id AS batch_id, NULL, NULL, NULL
	FROM image_batch AS batch INDEXED BY image_batch_activity
	WHERE batch.closed_reason IS NULL AND batch.deadline>${now} AND (
		EXISTS (SELECT 1 FROM request_positions AS position WHERE position.slot<=batch.request_count
			AND NOT EXISTS (SELECT 1 FROM image_job AS first INDEXED BY image_attempt
				WHERE first.batch_id=batch.id AND first.slot=position.slot AND first.attempt=1))
		OR EXISTS (
			SELECT 1 FROM image_job AS job INDEXED BY image_attempt
			WHERE job.batch_id=batch.id AND job.attempt<=batch.retry_limit
			AND (job.retry_state='ready' OR (job.retry_state IN ('watch','settlement')
				AND job.pause_reason IS NOT 'credential-changed'))
			AND NOT EXISTS (SELECT 1 FROM image_job AS newer INDEXED BY image_attempt
				WHERE newer.batch_id=batch.id AND newer.slot=job.slot AND newer.attempt>job.attempt)
		)
	)`;

/**
 * When the job entered its phase. A due-less Save claim is Retry missing positions, which leaves
 * the phase time alone so that one publishing nothing keeps the set's ending: it starts when
 * claimed.
 */
const since = sql.raw(`CASE
	WHEN image_job.state='completed' AND image_job.save_due IS NULL AND image_job.save_attempt IS NOT NULL
		THEN COALESCE(image_job.save_claimed_at, image_job.phase_changed_at, image_job.created_at)
	ELSE COALESCE(image_job.phase_changed_at, image_job.created_at) END`);
/**
 * A job that ended its active work: refused or lost, or completed with Save settled. A Gallery
 * removal is no ending; another hold is Save's failure.
 */
const ended = sql.raw(`(image_job.state IN ('failed','rejected','unknown')
	OR (image_job.state='completed' AND image_job.save_due IS NULL AND image_job.save_attempt IS NULL
		AND (image_job.save_hold IS NULL OR image_job.save_hold<>'removed')))`);

type Job = {
	id: string;
	provider: ProviderId;
	model: string;
	operation: string | null;
	state: JobState;
	video: 0 | 1;
	/** When the job entered its current phase. */
	time: number;
};
type DispatchFields = { batch_id: string | null; slot: number | null; attempt: number | null };
type ActiveRow = Job &
	DispatchFields & {
		phase: FilePhase | null;
		progress: number | null;
		requests: number | null;
		started: number;
		total: number;
	};
type SlotCount = {
	job_id: string;
	files: number;
	/** File slots not yet uploaded. */
	unsent: number;
	/** The slot producing bytes, and the next eligible slot for a wait before it does. */
	sending: number | null;
	next: number | null;
};
type RecentRow = Omit<Job, "state" | "video"> &
	DispatchFields & {
		phase: RecentPhase | "stopped";
		save_failure: SaveFailure | null;
		set_attempt: string | null;
	};

/**
 * One read for `/activity`: the oldest `limit` active groups with the total group count, and the
 * `limit` latest endings in the `windowMs` before `now`. Active and recent job lookups use their
 * own indexes, and file slots are counted only for the jobs returned. Waiting Saves and tracked
 * jobs first pass the `readability` check AutoSave and Jobs use, called once for all their
 * credential scopes. It selects no prompt, link, key or provider text, and writes nothing.
 */
export async function activityRows(
	{ use }: Installation,
	now: number,
	windowMs: number,
	limit: number,
	readability: () => Promise<(job: JobCredentialScope) => boolean>,
) {
	const scope = sql`image_job.provider, image_job.revision, image_job.model, ${videoJobSql} AS video`;
	const scopes = await use((db) =>
		db.all<Scope>(
			sql.join(
				[
					sql`SELECT ${scope} FROM image_job INDEXED BY image_job_activity
						WHERE ${untracked(now, [])} AND ${waitingSave(now)}`,
					...tracked(now, []).map(
						(where) =>
							sql`SELECT ${scope} FROM image_job INDEXED BY image_job_tracking WHERE ${where}`,
					),
				],
				sql` UNION `,
			),
		),
	);
	const readable = scopes.length ? await readability() : () => true;
	const unreadable = scopes.filter(
		(scope) => !readable({ ...scope, video_terms: scope.video ? "" : null }),
	);
	return use(async (db) => {
		// Group explicit Seedream dispatches before the limit. The bounded set of attempts per
		// dispatch makes the members of each selected group a bounded read too. Use the dispatch's
		// start for ordering even as its attempts move in and out of active work.
		const items =
			await db.all<ActiveRow>(sql`WITH request_positions(slot) AS (VALUES (1),(2),(3),(4),(5)),
		work AS MATERIALIZED (${active(
			now,
			unreadable,
			sql`image_job.id, image_job.provider, image_job.model, image_job.operation,
						image_job.state, image_job.file_phase AS phase, ${videoJobSql} AS video,
						${since} AS time, image_job.created_at, image_job.batch_id, image_job.slot,
						image_job.attempt, image_job.video_progress AS progress`,
		)} UNION ALL ${pendingDispatches(now)}), groups AS (
			SELECT COALESCE(work.batch_id,work.id) AS group_id, work.batch_id,
				COALESCE(image_batch.created_at, MIN(work.created_at)) AS started,
				COUNT(*) OVER () AS total FROM work
			LEFT JOIN image_batch ON image_batch.id=work.batch_id
			GROUP BY work.batch_id, COALESCE(work.batch_id,work.id)
			ORDER BY started, group_id LIMIT ${limit}
		)
		SELECT work.*, groups.total, groups.started, image_batch.request_count AS requests FROM groups
		JOIN work ON work.batch_id IS groups.batch_id AND COALESCE(work.batch_id,work.id)=groups.group_id
		LEFT JOIN image_batch ON image_batch.id=groups.batch_id
		ORDER BY groups.started, groups.group_id, work.slot, work.attempt, work.id`);
		const files = items.filter((item) => item.phase).map((item) => sql`${item.id}`);
		const slots = files.length
			? await db.all<SlotCount>(sql`SELECT job_id, COUNT(*) AS files,
					TOTAL(outcome IN ('unsent','uploading','retrying')) AS unsent,
					MAX(CASE WHEN outcome='uploading' THEN position END) AS sending,
					MIN(CASE WHEN outcome IN ('unsent','uploading','retrying') THEN position END) AS next
				FROM file_slot WHERE job_id IN (${sql.join(files, sql`,`)}) GROUP BY job_id`)
			: [];
		// A closure without an attempt has no job ending to wake an idle Jobs view.
		// Limit the endings before looking up their saved Gallery rows by job ID.
		const cutoff = now - windowMs;
		const recent = await db.all<RecentRow>(sql`WITH endings AS MATERIALIZED (
			SELECT image_job.id, image_job.provider, image_job.model,
				image_job.operation, image_job.batch_id, image_job.slot, image_job.attempt,
				CASE WHEN image_job.state='unknown' THEN 'uncertain'
					WHEN image_job.state<>'completed' OR image_job.save_hold IS NOT NULL THEN 'failed'
					ELSE 'completed' END AS phase,
				CASE WHEN image_job.state='completed' THEN
					CASE image_job.save_hold WHEN 'failed' THEN 'download-failed' ELSE image_job.save_hold END
				END AS save_failure,
				image_job.phase_changed_at AS time
			FROM image_job INDEXED BY image_job_phase_changed
			WHERE image_job.phase_changed_at>${cutoff} AND ${ended}
			UNION ALL
			SELECT batch.id, batch.provider, batch.model, NULL, batch.id, NULL, NULL, 'stopped', NULL, batch.closed_at
			FROM image_batch AS batch INDEXED BY image_batch_recent
			WHERE batch.closed_at>${cutoff} AND batch.closed_reason<>'finished'
			AND NOT EXISTS (SELECT 1 FROM image_job INDEXED BY image_attempt WHERE batch_id=batch.id)
			ORDER BY time DESC, id LIMIT ${limit}
		)
		SELECT endings.id, endings.provider, endings.model, endings.operation, endings.batch_id,
			endings.slot, endings.attempt, endings.save_failure, endings.time, g.set_attempt,
			CASE WHEN g.state='saved' THEN 'saved' ELSE endings.phase END AS phase
		FROM endings LEFT JOIN gallery_image AS g
			ON endings.phase='completed' AND g.job_id=endings.id AND g.state='saved'
		ORDER BY endings.time DESC, endings.id`);
		const counts = new Map(slots.map((slot) => [slot.job_id, slot]));
		const ahead = items.some(({ phase }) => phase === "waiting")
			? await waitingUploadCounts(db)
			: null;
		return {
			items: items.map((item) => ({
				...item,
				files: counts.get(item.id)?.files ?? 0,
				unsent: counts.get(item.id)?.unsent ?? 0,
				sending: counts.get(item.id)?.sending ?? null,
				next: counts.get(item.id)?.next ?? null,
				ahead: ahead?.get(item.id) ?? null,
			})),
			total: items[0]?.total ?? 0,
			recent,
		};
	});
}
