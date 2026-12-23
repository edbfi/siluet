import { type SQL, sql } from "drizzle-orm";
import type { RecentPhase, RecentUpload, SaveFailure } from "../../shared/activity/activity";
import type { ProviderId } from "../../shared/providers/connections";
import type { PairActivity } from "../services/jobs/pair-facts";
import { extensionWorkEnabled, jobWorkEnabled, wanStatus } from "./extension-trial";
import type { FilePhase } from "./file-attempt";
import { uploadLine } from "./file-line-position";
import { ordinaryGallery } from "./gallery-ownership";
import {
	currentCredential,
	type JobCredentialScope,
	type JobState,
	pollDeadlineSql,
	unpausedSql,
	videoJobSql,
} from "./image-job-store";
import type { Installation, StudioDatabase } from "./installation";
import { extensionEnabled } from "./runtime-installation";
import { expiredSave, originalWorkEnabled, pairMarkerPresent } from "./set-retry";
import { readsInSpanSql, statusCycle } from "./status-cycle";

/** An unclaimed Save whose links have not expired: AutoSave runs it only if it can read the key. */
const waitingSave = (
	now: number,
) => sql`image_job.state='completed' AND image_job.save_attempt IS NULL
	AND NOT ${expiredSave(now)}`;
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
const untracked = (
	workEnabled: SQL,
	now: number,
	unreadable: readonly Scope[],
) => sql`(image_job.state='submitting'
	OR (image_job.state='completed' AND image_job.save_hold IS NULL
		AND (image_job.save_due IS NOT NULL OR image_job.save_attempt IS NOT NULL)))
	AND ${workEnabled} AND (image_job.state<>'completed' OR
		image_job.save_attempt IS NOT NULL OR ${expiredSave(now)}
		OR (${unpausedSql} AND ${currentCredential}${readableSql(unreadable)}))`;
/**
 * Tracked jobs, one provider at a time from the `image_job_tracking` index: only those
 * acknowledged within the provider's retention are read, so jobs past it cost the poll nothing.
 * Of these, a paused, resting or manual job is not active. As on Jobs, a job whose next read
 * falls past its open span rests, and one in an `unreadable` scope is paused.
 */
const tracked = (statusEnabled: SQL, now: number, unreadable: readonly Scope[]) =>
	(Object.keys(statusCycle.endMs) as ProviderId[]).map(
		(provider) => sql`image_job.state IN ('waiting','running') AND image_job.provider=${provider}
			AND image_job.submission_recorded_at>${now - statusCycle.endMs[provider]}
			AND ${statusEnabled} AND ${unpausedSql} AND ${readsInSpanSql(pollDeadlineSql, now)}${readableSql(unreadable)}`,
	);
/** The active jobs' `columns`, by index: the planner keeps a partial index only when told to. */
const active = (
	workEnabled: SQL,
	statusEnabled: SQL,
	now: number,
	unreadable: readonly Scope[],
	columns: SQL,
) =>
	sql.join(
		[
			sql`SELECT ${columns} FROM image_job INDEXED BY image_job_activity WHERE ${untracked(workEnabled, now, unreadable)}`,
			...tracked(statusEnabled, now, unreadable).map(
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
type DraftFields = { draft: string | null; member: number | null; multiple: number };
type ActiveRow = Job &
	DraftFields &
	DispatchFields & {
		contract: string | null;
		file_references: number | null;
		phase: FilePhase | null;
		progress: number | null;
		requests: number | null;
		started: number;
		total: number;
		queued: number;
		uploading: number;
		submitting: number;
		tracking: number;
		saving: number;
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
	DraftFields &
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
	installation: Installation,
	now: number,
	windowMs: number,
	limit: number,
	readability: () => Promise<(job: JobCredentialScope) => boolean>,
	pairs?: PairActivity,
) {
	const { use } = installation;
	const extensionTrial = extensionEnabled(installation);
	const workEnabled = sql`(${originalWorkEnabled} AND ${extensionWorkEnabled(extensionTrial)})`;
	const statusEnabled = jobWorkEnabled(extensionTrial);
	const scope = sql`image_job.provider, image_job.revision, image_job.model, ${videoJobSql} AS video`;
	const scopes = await use((db) =>
		db.all<Scope>(
			sql.join(
				[
					sql`SELECT ${scope} FROM image_job INDEXED BY image_job_activity
						WHERE ${untracked(workEnabled, now, [])} AND ${waitingSave(now)}`,
					...tracked(statusEnabled, now, []).map(
						(where) =>
							sql`SELECT ${scope} FROM image_job INDEXED BY image_job_tracking WHERE ${where}`,
					),
				],
				sql` UNION `,
			),
		),
	);
	const readable = scopes.length || pairs ? await readability() : () => true;
	const unreadable = scopes.filter(
		(scope) => !readable({ ...scope, video_terms: scope.video ? "" : null }),
	);
	const selected = (ids: readonly string[]) =>
		sql`image_job.id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`;
	const columns = sql`image_job.id, image_job.provider, image_job.model, image_job.operation,
    image_job.state, image_job.file_phase AS phase, ${videoJobSql} AS video,
    ${since} AS time, image_job.created_at, image_job.batch_id, image_job.slot,
    image_job.attempt, image_job.video_progress AS progress`;
	// Select pairs and project their rows in one use, so a pause cannot fall between them.
	const read = (paired: boolean) =>
		use(async (db) =>
			project(
				db,
				pairs && paired ? await pairs.read(db, now - windowMs, readable, now) : undefined,
			),
		);
	const paired = !!pairs?.enabled();
	const rows = await read(paired);
	return paired && !pairs?.enabled() ? read(false) : rows;

	async function project(db: StudioDatabase, found?: Awaited<ReturnType<PairActivity["read"]>>) {
		// The ordinary branches never match a pair.
		const pairWork = found?.active.length
			? sql` UNION ALL SELECT ${columns} FROM image_job WHERE ${selected(found.active)}`
			: sql.empty();
		const pairEnded = found?.ended.length
			? sql`(${wanStatus} OR ${selected(found.ended)})`
			: wanStatus;
		// A grant can outlive its initiating job. It keeps the group visible,
		// but never contributes a live member or displaces a member's figure.
		const items =
			await db.all<ActiveRow>(sql`WITH request_positions(slot) AS (VALUES (1),(2),(3),(4),(5)),
  work AS MATERIALIZED (${active(
		workEnabled,
		statusEnabled,
		now,
		unreadable,
		columns,
	)}${pairWork} UNION ALL ${pendingDispatches(now)}
   UNION ALL SELECT image_job.id,image_job.provider,image_job.model,image_job.operation,image_job.state,image_job.file_phase,
   ${videoJobSql},c.granted_at,image_job.created_at,NULL,NULL,NULL,NULL
   FROM draft_copy c INDEXED BY draft_grants CROSS JOIN image_job
   WHERE c.outcome IN ('granted','uploading','retrying') AND image_job.id=c.granted_to AND image_job.state<>'submitting' AND ${workEnabled}
  ), grouped AS MATERIALIZED (
   SELECT work.*, COALESCE(m.batch_id,work.batch_id,work.id) AS group_id,
   m.batch_id AS draft,m.position AS member,
   COALESCE(anchor.created_at,b.created_at,work.created_at) AS started
   FROM work LEFT JOIN draft_member m ON work.batch_id IS NULL AND m.job_id=work.id
   LEFT JOIN draft_member first_member ON first_member.batch_id=m.batch_id AND first_member.position=1
   LEFT JOIN image_job anchor ON anchor.id=first_member.job_id
   LEFT JOIN image_batch b ON b.id=work.batch_id
  ), groups AS (
   SELECT group_id, started,COUNT(*) OVER () AS total,
    SUM(state='submitting' AND phase='waiting') AS queued,
    SUM(state='submitting' AND phase IN ('claimed','uploading','uploaded')) AS uploading,
    SUM(state='submitting' AND (phase IS NULL OR phase='editing')) AS submitting,
    SUM(state IN ('waiting','running')) AS tracking,SUM(state='completed') AS saving
   FROM grouped GROUP BY group_id,started ORDER BY started,group_id LIMIT ${limit}
  ), visible AS (
   SELECT g.*,groups.total,groups.queued,groups.uploading,groups.submitting,groups.tracking,groups.saving,
    b.request_count AS requests,
    ROW_NUMBER() OVER (PARTITION BY g.group_id ORDER BY g.state IN ('rejected','unknown'),g.member) AS ordinal
   FROM grouped g JOIN groups ON groups.group_id=g.group_id
   LEFT JOIN image_batch b ON b.id=g.batch_id
  ) SELECT visible.*,
   j.contract,j.file_references,
   EXISTS(SELECT 1 FROM draft_member m WHERE m.batch_id=visible.draft AND m.position=2) AS multiple
   FROM visible LEFT JOIN image_job j ON j.id=visible.id AND visible.phase IS NOT NULL
    AND visible.provider='poyo'
    AND ((visible.model='kling-4.0-image'
      AND visible.operation IN ('reference-image-edit','sequential-image-set'))
     OR (visible.model IN ('kling-o1-image-edit','kling-o3-image-edit')
      AND visible.operation='reference-image-edit')
     OR (visible.model='kling-o3-image' AND visible.operation='text-to-image'))
   WHERE visible.draft IS NULL OR visible.ordinal<=${limit}
   ORDER BY visible.started,visible.group_id,CASE WHEN visible.draft IS NOT NULL THEN visible.ordinal END,visible.slot,visible.attempt,visible.id`);
		const drafts = items.filter((item) => item.draft && item.phase);
		const line =
			drafts.length || items.some(({ phase }) => phase === "waiting") ? await uploadLine(db) : null;
		const draftFiles = drafts.length
			? await db.all<{ batch_id: string; files: number }>(sql`
    SELECT batch_id,COUNT(*) AS files FROM json_each(${JSON.stringify([...new Set(drafts.map((item) => item.draft))])}) AS selected
    CROSS JOIN draft_slot WHERE batch_id=CAST(selected.value AS TEXT)
    AND member=1 AND position IS file GROUP BY batch_id`)
			: [];
		const fileCounts = new Map(draftFiles.map((row) => [row.batch_id, row.files]));
		const files = items.filter((item) => item.phase && !item.draft).map((item) => sql`${item.id}`);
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
					WHEN image_job.state<>'completed' OR (image_job.save_hold IS NOT NULL AND NOT ${pairMarkerPresent}) THEN 'failed'
					ELSE 'completed' END AS phase,
				CASE WHEN image_job.state='completed' AND NOT ${pairMarkerPresent} THEN
					CASE image_job.save_hold WHEN 'failed' THEN 'download-failed' ELSE image_job.save_hold END
				END AS save_failure,
				image_job.phase_changed_at AS time
			FROM image_job INDEXED BY image_job_phase_changed
			WHERE image_job.phase_changed_at>${cutoff} AND CASE WHEN ${pairMarkerPresent}
				THEN ${pairEnded} AND image_job.state IN ('failed','rejected','unknown','completed')
				ELSE ${ended} END
			UNION ALL
			SELECT batch.id, batch.provider, batch.model, NULL, batch.id, NULL, NULL, 'stopped', NULL, batch.closed_at
			FROM image_batch AS batch INDEXED BY image_batch_recent
			WHERE batch.closed_at>${cutoff} AND batch.closed_reason<>'finished'
			AND NOT EXISTS (SELECT 1 FROM image_job INDEXED BY image_attempt WHERE batch_id=batch.id)
			ORDER BY time DESC, id LIMIT ${limit}
		)
		SELECT endings.id, endings.provider, endings.model, endings.operation, endings.batch_id,
			endings.slot, endings.attempt, endings.save_failure, endings.time, g.set_attempt,
   m.batch_id AS draft,m.position AS member,
   EXISTS(SELECT 1 FROM draft_member second WHERE second.batch_id=m.batch_id AND second.position=2) AS multiple,
			CASE WHEN g.state='saved' THEN 'saved' ELSE endings.phase END AS phase
		FROM endings LEFT JOIN draft_member m ON m.job_id=endings.id LEFT JOIN gallery_image AS g
			ON endings.phase='completed' AND g.job_id=endings.id AND g.state='saved'
			AND ${ordinaryGallery(sql`endings.id`)}
		ORDER BY endings.time DESC, endings.id`);
		// Settlement can precede a member's handoff or follow its stop. Follow
		// assignments from the two indexed sets, never scan settled copies.
		const recentUploads = await db.all<RecentUpload>(sql`WITH candidates AS MATERIALIZED (
   SELECT m.batch_id,m.position FROM image_job j INDEXED BY image_job_phase_changed
   CROSS JOIN draft_member m WHERE j.phase_changed_at>${cutoff} AND m.job_id=j.id
   UNION SELECT batch_id,position FROM draft_member INDEXED BY draft_live WHERE live=1
  ) SELECT DISTINCT c.batch_id AS batch,c.file,c.copy,c.settled_at AS time,c.outcome,c.uncertain
  FROM candidates x CROSS JOIN draft_slot s CROSS JOIN draft_copy c
  WHERE s.batch_id=x.batch_id AND s.member=x.position AND s.position IS s.file
  AND c.batch_id=s.batch_id AND c.file=s.file AND c.copy=s.copy AND c.settled_at>${cutoff}
  ORDER BY time DESC,batch,c.file,c.copy DESC LIMIT ${limit}`);
		const counts = new Map(slots.map((slot) => [slot.job_id, slot]));
		return {
			items: items.map((item) => ({
				...item,
				files: item.draft ? (fileCounts.get(item.draft) ?? 0) : (counts.get(item.id)?.files ?? 0),
				transfer: item.draft ? line?.byBatch.get(item.draft) : undefined,
				unsent: counts.get(item.id)?.unsent ?? 0,
				sending: counts.get(item.id)?.sending ?? null,
				next: counts.get(item.id)?.next ?? null,
				ahead: line?.ahead.get(item.id) ?? null,
			})),
			total: items[0]?.total ?? 0,
			recentUploads,
			recent,
		};
	}
}
