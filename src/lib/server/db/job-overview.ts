import { type SQL, sql } from "drizzle-orm";
import { SQLiteDialect } from "drizzle-orm/sqlite-core";
import type { SetMime } from "../../shared/gallery/image-set";
import {
	type HistoryCursor,
	type HistoryFilter,
	type HistoryPhase,
	historyLimit,
	type OverviewQuery,
} from "../../shared/jobs/history";
import type { PairFact } from "../services/jobs/pair-facts";
import { pairBindingPrefix } from "../services/queue/contracts/shared-video-binding";
import { extensionMarker, extensionWorkEnabled, jobWorkEnabled } from "./extension-trial";
import { verifyingOriginal } from "./gallery-delivery";
import type { ImageBatch } from "./image-batch-store";
import {
	type ImageJob,
	type JobCredentialScope,
	jobCredentialState,
	pollDeadlineSql,
	unpausedSql,
	videoJobSql,
} from "./image-job-store";
import type { StudioDatabase as Tx } from "./installation";
import { localSetWork } from "./set-capture";
import {
	expiredSave,
	listedWorkEnabled,
	liveLinks,
	originalSet,
	pairMarkerPresent,
	productionId,
	resultEnd,
	saveEnd,
	sharedOriginal,
} from "./set-retry";
import { cycleBoundarySql, readsInSpanSql } from "./status-cycle";

export type HistoryGroup = { id: string; type: "dispatch" | "draft" | "job" };
type Group = HistoryGroup & { started: number; first: string };
type PairFacts = ReadonlyMap<string, PairFact>;
/** Pair facts for one read. A repeated ID returns the same fact. */
export type PairReads = {
	/** Cached pair filters hold only for one runtime, its availability and its model list. */
	source: string;
	read: (ids: string[]) => Promise<PairFacts>;
	/** Jobs with a file that disappeared or came back since the last call. */
	moved: () => Promise<string[]>;
};
// A primary can already count as saved while its preview is being checked.
export const verifyingJob = (
	now: number,
	credential: SQL,
) => sql`(image_job.state='completed' AND image_job.save_hold IS NULL
 AND ((image_job.save_due IS NULL AND ${verifyingOriginal(sql`image_job.id`)})
 OR (${localSetWork(now, credential)})))`;
const galleryJoin = sql`LEFT JOIN gallery_image g ON g.job_id=image_job.id AND NOT ${pairMarkerPresent}`;
const saved = sql`(g.state IS 'saved' OR (EXISTS(SELECT 1 FROM gallery_original o
  WHERE o.job_id=image_job.id AND o.candidate=0 AND o.available=1) AND NOT ${pairMarkerPresent}))`;
const missing = sql`(g.state='saved' AND g.set_attempt IS NOT NULL AND EXISTS(
 SELECT 1 FROM gallery_member p WHERE p.job_id=g.job_id AND p.set_attempt=g.set_attempt AND p.state<>'saved'))`;
const retry = sql`EXISTS(SELECT 1 FROM gallery_missing_retry r WHERE r.job_id=image_job.id)`;
const removing = sql`(image_job.save_hold='removed' AND NOT ${pairMarkerPresent} AND image_job.id IN
 (SELECT job_id FROM gallery_original_removal))`;
export async function historyState(
	tx: Tx,
	readable: (scope: JobCredentialScope) => boolean,
	now: number,
	extensionTrial = false,
	pairs?: PairReads,
) {
	const workEnabled = sql`(${listedWorkEnabled} AND ${extensionWorkEnabled(extensionTrial)})`;
	const { credential, access } = await jobCredentialState(tx, readable);
	// Wan may keep its independent status checks even when delivery is disabled.
	const paused = sql`(NOT (CASE WHEN image_job.state IN ('waiting','running')
		THEN ${jobWorkEnabled(extensionTrial, listedWorkEnabled)} ELSE ${workEnabled} END)
		OR NOT ${unpausedSql} OR (image_job.task_id IS NOT NULL AND NOT ${credential}))`;
	const unheld = sql`(image_job.state='completed' AND image_job.save_hold IS NULL)`;
	const saving = sql`(${unheld} AND (image_job.save_due IS NOT NULL
 AND ${unpausedSql} AND ${credential} AND NOT ${expiredSave(now)})
 OR ((${unheld} AND image_job.save_attempt IS NOT NULL OR ${retry})
 AND (NOT ${originalSet} OR ${liveLinks(now)}) AND (NOT ${productionId} OR NOT ${expiredSave(now)})))`;

	return {
		now,
		extensionTrial,
		workEnabled,
		paused,
		saving: sql`(${workEnabled} AND ${saving})`,
		verifying: sql`(${workEnabled} AND ${verifyingJob(now, credential)})`,
		access,
		pairs,
	};
}
export type HistoryState = Awaited<ReturnType<typeof historyState>>;

type MemberFilter = Exclude<HistoryFilter, "all">;
function matches(
	filter: MemberFilter,
	{ now, paused, saving, verifying, workEnabled }: HistoryState,
) {
	switch (filter) {
		case "saved":
			return saved;
		case "active":
			return sql`((image_job.state='submitting' AND ${workEnabled}) OR ${saving} OR ${verifying}
  OR (image_job.state IN ('waiting','running') AND NOT ${paused} AND ${readsInSpanSql(pollDeadlineSql, now)}))`;
		case "attention":
			// A saved original outlives its link. A failed or unsupported preview still needs attention.
			return sql`(image_job.state IN ('failed','unknown','rejected') OR ${removing}
  OR (image_job.state='submitting' AND NOT ${workEnabled})
  OR (${paused} AND (image_job.state IN ('waiting','running')
   OR (image_job.state='completed' AND NOT ${pairMarkerPresent} AND NOT ${saved} AND image_job.save_hold IS NULL
    AND NOT ${verifying} AND (image_job.save_due IS NOT NULL OR image_job.save_attempt IS NOT NULL))))
  OR (image_job.state='completed' AND (g.state='unavailable' OR ${missing}
   OR (image_job.save_hold IN ('webm','unsupported','failed') AND NOT ${pairMarkerPresent})
   OR (${expiredSave(now)} AND NOT ${pairMarkerPresent} AND NOT ${saved} AND image_job.save_hold IS NULL AND NOT ${verifying}))))`;
	}
}

/** A Seedream request may be pending before its first attempt. Superseded
 * failures stay on the dispatch, but no longer need attention. */
function dispatchFilter(filter: MemberFilter, state: HistoryState) {
	const retryable = sql`(b.closed_reason IS NULL AND image_job.attempt<=b.retry_limit
  AND image_job.retry_state IN ('ready','watch','settlement')
  AND NOT EXISTS(SELECT 1 FROM image_job e WHERE e.batch_id=b.id AND e.slot=image_job.slot
  AND json_extract(e.billing,'$.status')='conflicting'))`;
	const latest = sql`NOT EXISTS(SELECT 1 FROM image_job n WHERE n.batch_id=b.id
  AND n.slot=image_job.slot AND n.attempt>image_job.attempt)`;
	const attempt =
		filter === "attention"
			? sql`(${matches(filter, state)} AND
 (image_job.state='completed' OR (${latest} AND ${retryable} IS NOT TRUE)))`
			: filter === "active"
				? sql`(${matches(filter, state)} OR (${latest} AND ${retryable})
 OR (b.closed_reason IS NULL AND image_job.state IN ('waiting','running') AND NOT ${state.paused}))`
				: matches(filter, state);
	return sql`(EXISTS(SELECT 1 FROM image_job INDEXED BY image_attempt ${galleryJoin}
  WHERE image_job.batch_id=b.id AND ${attempt})
  ${
		filter === "saved"
			? sql.empty()
			: sql`OR (b.closed_reason IS ${filter === "active" ? sql`NULL` : sql`NOT NULL`}
  AND NOT EXISTS(SELECT 1 FROM image_job a WHERE a.batch_id=b.id AND a.slot=b.request_count AND a.attempt=1))`
	})`;
}

export const pairBound = sql`coalesce(instr(image_job.binding,${pairBindingPrefix}),0)=1`;
const ids = (rows: readonly { id: string }[]) => rows.map(({ id }) => id);
const among = (values: readonly string[]) =>
	sql`IN (SELECT value FROM json_each(${JSON.stringify(values)}))`;
const listed = (facts: PairFacts, include: (fact: PairFact) => boolean) =>
	sql`image_job.id ${among([...facts].filter(([, fact]) => include(fact)).map(([id]) => id))}`;

function groupFilters(filter: MemberFilter, state: HistoryState, pairs?: PairFacts) {
	const member = filter === "active" ? sql`image_job` : sql`image_job ${galleryJoin}`;
	const ordinary = matches(filter, state);
	const match = pairs?.size
		? sql`CASE WHEN ${listed(pairs, () => true)} THEN ${listed(pairs, (fact) => fact[filter])} ELSE ${ordinary} END`
		: ordinary;
	return {
		job: sql`EXISTS (SELECT 1 FROM ${member} WHERE image_job.id=d.id AND ${match})`,
		draft: sql`EXISTS (SELECT 1 FROM draft_member m CROSS JOIN ${member}
			WHERE m.batch_id=d.id AND image_job.id=m.job_id AND ${match})`,
		dispatch: sql`EXISTS (SELECT 1 FROM image_batch b WHERE b.id=d.id AND ${dispatchFilter(filter, state)})`,
	};
}

// Zero means invalidated by a write. NULL means no dependence on the clock
// or access. A manual job can still change if its key becomes unreadable.
function nextRefresh(type: HistoryGroup["type"], now: number, pairs?: PairFacts) {
	const manual = Number.MAX_SAFE_INTEGER;
	// Unlink can finish after the job update, without another job or manifest write.
	// Keep an orphan reservation due until it clears. Member changes
	// already invalidate the anchor through the layout's triggers.
	const soonest = Math.min(
		...[...(pairs?.values() ?? [])].map(({ recheckAt }) => recheckAt || manual),
	);
	const timed = pairs?.size
		? sql`WHEN ${listed(pairs, ({ recheckAt }) => recheckAt === 0)} THEN 0
 WHEN ${listed(pairs, ({ recheckAt }) => !!recheckAt)} THEN ${soonest}
 WHEN ${listed(pairs, ({ recheckAt }) => recheckAt === null)} THEN ${manual}`
		: sql.empty();
	const next = sql`CASE WHEN ${removing} OR EXISTS(SELECT 1 FROM gallery_staging
 WHERE job_id=image_job.id AND (media_position>0)<>EXISTS
 (SELECT 1 FROM gallery_pair_member WHERE job_id=image_job.id)) THEN 0 ${timed}
		WHEN image_job.state='submitting' AND ${extensionMarker} THEN ${manual}
		WHEN image_job.state IN ('waiting','running')
			THEN COALESCE(${cycleBoundarySql(pollDeadlineSql, now)},${manual})
		WHEN image_job.state='completed' AND image_job.save_hold IS NULL AND
			(image_job.save_due IS NOT NULL OR image_job.save_attempt IS NOT NULL
			OR (${saveEnd} IS NOT NULL AND (NOT ${saved} OR (${originalSet} AND ${retry}))))
			THEN CASE WHEN ${saveEnd}>${now} THEN ${saveEnd} ELSE ${manual} END
		WHEN ${sharedOriginal} AND ${verifyingOriginal(sql`image_job.id`)} THEN ${manual} END`;
	const from = sql`image_job ${galleryJoin}`;
	if (type === "draft")
		return sql`(SELECT MIN(${next}) FROM draft_member m CROSS JOIN ${from}
			WHERE m.batch_id=d.id AND image_job.id=m.job_id)`;
	const id = type === "job" ? sql`image_job.id` : sql`image_job.batch_id`;
	return sql`(SELECT MIN(${next}) FROM ${from} WHERE ${id}=d.id)`;
}

type GroupPair = { id: string; group_id: string };
function duePairs(tx: Tx, due: SQL) {
	return tx.all<GroupPair>(sql`
		SELECT image_job.id,d.id AS group_id FROM draft_overview d INDEXED BY draft_overview_refresh
			CROSS JOIN image_job ON image_job.id=d.id WHERE ${due} AND d.type='job' AND ${pairBound}
		UNION ALL SELECT image_job.id,d.id AS group_id FROM draft_overview d INDEXED BY draft_overview_refresh
			CROSS JOIN draft_member m ON m.batch_id=d.id CROSS JOIN image_job ON image_job.id=m.job_id
			WHERE ${due} AND d.type='draft' AND ${pairBound}`);
}

async function invalidate(tx: Tx, jobs: readonly string[]) {
	if (jobs.length)
		await tx.run(sql`UPDATE draft_overview SET refresh=0 WHERE refresh IS NOT 0 AND id IN (
 SELECT COALESCE((SELECT batch_id FROM draft_member WHERE job_id=s.value),
 (SELECT batch_id FROM image_job WHERE id=s.value),s.value)
 FROM json_each(${JSON.stringify(jobs)}) s)`);
}

/** Recompute the matching groups. Returns the pairs among them. */
async function updateFilters(tx: Tx, state: HistoryState, due: SQL) {
	const pending = await tx.all<{ type: HistoryGroup["type"] }>(
		sql`SELECT DISTINCT type FROM draft_overview d INDEXED BY draft_overview_refresh WHERE ${due}`,
	);
	const members = state.pairs && pending.length ? await duePairs(tx, due) : [];
	const pairs = await state.pairs?.read(ids(members));
	for (const { type } of pending)
		await tx.run(sql`UPDATE draft_overview AS d INDEXED BY draft_overview_refresh
			SET active=${groupFilters("active", state, pairs)[type]},
				attention=${groupFilters("attention", state, pairs)[type]},
				saved=${groupFilters("saved", state, pairs)[type]},
				refresh=${nextRefresh(type, state.now, pairs)}
			WHERE ${due} AND type=${type}`);
	return members;
}

// One connection owns the projection. Restart, a backward clock step or
// changed access rechecks every sensitive group, even after an interrupted read.
const previous = new WeakMap<
	Tx,
	Pick<HistoryState, "now" | "access" | "extensionTrial"> & { source?: string }
>();
async function refreshFilters(tx: Tx, state: HistoryState) {
	const last = previous.get(tx);
	// Earlier builds could retain disputed Save state indefinitely in
	// any filter. Use the partial indexes once on reopen.
	if (!last) {
		await tx.run(sql`UPDATE draft_overview INDEXED BY draft_overview_active
 SET refresh=0 WHERE active=1 AND refresh IS NULL`);
		await tx.run(sql`UPDATE draft_overview INDEXED BY draft_overview_saved
 SET refresh=0 WHERE saved=1 AND refresh IS NULL`);
		await tx.run(sql`UPDATE draft_overview INDEXED BY draft_overview_attention
 SET refresh=0 WHERE attention=1 AND refresh IS NULL`);
	}
	// Layout v15 has no trigger for staging. Invalidate only the owning groups
	// from the live staging queue, including drafts and dispatches.
	const orphaned = await tx.all<{ job_id: string }>(sql`SELECT s.job_id FROM gallery_staging s
 WHERE (s.media_position>0)<>EXISTS (SELECT 1 FROM gallery_pair_member WHERE job_id=s.job_id)`);
	await invalidate(
		tx,
		orphaned.map((row) => row.job_id),
	);
	const { now, access, extensionTrial, pairs } = state;
	const source = pairs?.source;
	if (last?.source !== source)
		await invalidate(
			tx,
			ids(await tx.all<{ id: string }>(sql`SELECT id FROM image_job WHERE ${pairBound}`)),
		);
	if (pairs) await invalidate(tx, await pairs.moved());
	const due =
		last?.access === access && last.extensionTrial === extensionTrial && last.now <= now
			? sql`refresh IS NOT NULL AND refresh<=${now}`
			: sql`refresh IS NOT NULL`;
	previous.delete(tx);
	const members = await updateFilters(tx, state, due);
	previous.set(tx, { now, access, extensionTrial, source });
	return members;
}

/** Diagnostics can name the dispatch itself or one of its attempts. */
export function dispatchAnchor(tx: Tx, id: string) {
	return tx.get<HistoryCursor>(sql`SELECT started,id FROM draft_overview
		WHERE type='dispatch' AND id=COALESCE((SELECT batch_id FROM image_job WHERE id=${id}),${id})`);
}

/** List a pair only under the facts its counts use. A cached match can predate them. */
export async function overviewPage(tx: Tx, query: OverviewQuery, state: HistoryState) {
	const { pairs } = state;
	const filtered = query.filter && query.filter !== "all";
	const refreshed = filtered ? await refreshFilters(tx, state) : [];
	const checked = new Set(refreshed.map((row) => row.group_id));
	for (;;) {
		const page = await selectPage(tx, query);
		if (!pairs) return page;
		const members = await pagePairs(tx, page.items);
		const cached = members.filter((row) => !checked.has(row.group_id));
		if (!filtered || !cached.length) {
			// Authenticate the page together rather than group by group.
			await pairs.read(ids(members));
			return page;
		}
		const groups = [...new Set(cached.map((row) => row.group_id))];
		for (const id of groups) checked.add(id);
		await updateFilters(tx, state, sql`refresh IS NOT NULL AND d.id ${among(groups)}`);
	}
}

function pagePairs(tx: Tx, groups: readonly Group[]) {
	const type = (value: HistoryGroup["type"]) => among(ids(groups.filter((g) => g.type === value)));
	return tx.all<GroupPair>(sql`SELECT id,id AS group_id FROM image_job
		WHERE id ${type("job")} AND ${pairBound}
		UNION ALL SELECT image_job.id,m.batch_id AS group_id FROM draft_member m
			CROSS JOIN image_job ON image_job.id=m.job_id WHERE m.batch_id ${type("draft")} AND ${pairBound}`);
}

/** Count matching anchors independently of the cursor. Seek the remaining
 * ties and the older starts separately so Turso can use both index keys. */
async function selectPage(tx: Tx, { filter = "all", after, at }: OverviewQuery) {
	const all = filter === "all";
	const match = all ? sql`1` : sql`${sql.identifier(filter)}=1`;
	const count = await tx.get<{ total: number }>(
		all
			? sql`SELECT COUNT(*) AS total FROM draft_overview`
			: sql`SELECT ${sql.identifier(filter)} AS total FROM draft_totals WHERE singleton=1`,
	);
	if (!count?.total) return { items: [], total: 0, next: null };
	const index = sql.identifier(`draft_overview_${all ? "order" : filter}`);
	const select = sql`SELECT id,type,started,first FROM draft_overview d INDEXED BY ${index}`;
	const limit = historyLimit + 1;
	// A diagnostic link includes its target. Ordinary pagination skips the previous page's last row.
	const cursor = at ?? after;
	const comparison = at ? sql`>=` : sql`>`;
	const items = cursor
		? await tx.all<Group>(sql`${select} WHERE started=${cursor.started} AND id ${comparison} ${cursor.id}
			AND ${match} ORDER BY id LIMIT ${limit}`)
		: [];
	if (items.length < limit) {
		const older = cursor ? sql`started<${cursor.started} AND` : sql.empty();
		items.push(
			...(await tx.all<Group>(sql`${select} WHERE ${older} ${match}
			ORDER BY started DESC,id LIMIT ${limit - items.length}`)),
		);
	}
	const more = items.length > historyLimit;
	if (more) items.pop();
	const last = items.at(-1);
	return {
		items,
		total: count.total,
		next: last && more ? { started: last.started, id: last.id } : null,
	};
}

export async function dispatchRows(tx: Tx, id: string) {
	const batch = await tx.get<ImageBatch>(sql`SELECT * FROM image_batch WHERE id=${id}`);
	if (!batch) throw Error("Missing dispatch.");
	const attempts = await tx.all<{ id: string }>(
		sql`SELECT id FROM image_job WHERE batch_id=${id} ORDER BY slot,attempt`,
	);
	return { batch, ids: attempts.map((row) => row.id) };
}

export type AmountRow = Pick<
	ImageJob,
	"provider" | "quote" | "billing" | "state" | "file_phase" | "task_id" | "business_id" | "skipped"
> & { video: number };
type Member = AmountRow &
	Pick<ImageJob, "submission_recorded_at" | "expires_at" | "next_read_at"> & {
		job_id: string;
		position: number;
		phase: HistoryPhase;
		verifying: number;
		deadline: number | null;
	};
function groupFrom({ type, id }: HistoryGroup) {
	if (type === "draft")
		return {
			from: sql`draft_member m CROSS JOIN image_job`,
			where: sql`m.batch_id=${id} AND image_job.id=m.job_id`,
			position: sql`m.position`,
		};
	return {
		from: sql`image_job`,
		where: type === "job" ? sql`image_job.id=${id}` : sql`image_job.batch_id=${id}`,
		position: type === "job" ? sql`1` : sql`(image_job.slot*5+image_job.attempt)`,
	};
}

export async function memberPairs(tx: Tx, group: HistoryGroup, { pairs }: HistoryState) {
	if (!pairs) return;
	const { from, where } = groupFrom(group);
	const rows = await tx.all<{ id: string }>(
		sql`SELECT image_job.id FROM ${from} WHERE ${where} AND ${pairBound}`,
	);
	return pairs.read(ids(rows));
}

const dialect = new SQLiteDialect();
/** Stream the visible groups in task order. Each task contributes once and
 * the accumulator retains one task, even across a large batch. Numeric SQL
 * aggregates would round the provider's decimal strings. */
export function memberAmounts(
	tx: Tx,
	group: HistoryGroup,
	{ now, paused, saving, verifying, workEnabled }: HistoryState,
): AsyncIterable<Member> {
	const { from, where, position } = groupFrom(group);
	const query =
		dialect.sqlToQuery(sql`SELECT image_job.id AS job_id,${position} AS position, ${verifying} AS verifying,
 image_job.provider,image_job.quote,image_job.billing,image_job.state,image_job.file_phase,
 image_job.task_id,image_job.business_id,image_job.skipped,${videoJobSql} AS video,
 image_job.submission_recorded_at,${resultEnd} AS expires_at,image_job.next_read_at,${pollDeadlineSql} AS deadline,
 CASE WHEN image_job.skipped IS NOT NULL OR image_job.file_phase IN ('unsent','stored','upload-unknown','upload-rejected') THEN 'unsent'
 WHEN image_job.state='unknown' THEN 'uncertain'
 WHEN image_job.state IN ('rejected','failed') THEN image_job.state
 WHEN image_job.state='submitting' AND NOT ${workEnabled} THEN 'paused'
 WHEN image_job.state='submitting' THEN CASE WHEN image_job.file_phase='waiting' THEN 'queued'
 WHEN image_job.file_phase IN ('claimed','uploading','uploaded') THEN 'uploading' ELSE 'submitting' END
 WHEN ${saving} THEN 'saving'
 WHEN ${saved} THEN 'saved'
 WHEN ${verifying} THEN 'saving'
 WHEN image_job.state='completed' AND ${pairMarkerPresent} THEN 'completed'
 WHEN image_job.state='completed' THEN CASE WHEN image_job.save_hold IN ('failed','unsupported','webm') OR g.state='unavailable'
 OR (image_job.save_hold IS NULL AND ${expiredSave(now)}) THEN 'failed'
 WHEN image_job.save_due IS NOT NULL THEN 'paused' ELSE 'completed' END
 WHEN ${paused} THEN 'paused' ELSE 'tracking' END AS phase
 FROM ${from} ${galleryJoin}
 WHERE ${where} ORDER BY image_job.task_id,position`);
	return tx.$client.iterate(query.sql, ...query.params);
}

export async function uploadCount(tx: Tx, group: HistoryGroup) {
	const row = await tx.get<{ count: number }>(
		group.type === "draft"
			? sql`SELECT COUNT(*) AS count FROM draft_copy WHERE batch_id=${group.id} AND (attempts>0 OR settled_at IS NULL)`
			: sql`SELECT COUNT(*) AS count FROM file_slot WHERE job_id=${group.id} AND attempts>0`,
	);
	return row?.count ?? 0;
}

export function thumbnails(tx: Tx, group: HistoryGroup) {
	const { from, where, position } = groupFrom(group);
	return tx.all<{
		jobId: string;
		mime: SetMime | "video/mp4";
	}>(sql`SELECT g.job_id AS jobId,g.mime FROM ${from}
 CROSS JOIN gallery_image g WHERE ${where} AND g.job_id=image_job.id AND g.state='saved' AND NOT ${pairMarkerPresent}
 ORDER BY ${position} LIMIT 4`);
}
