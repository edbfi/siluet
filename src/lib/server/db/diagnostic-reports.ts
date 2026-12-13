import { type SQL, sql } from "drizzle-orm";
import { type DiagnosticEvent, type StoredEvent, severity } from "../../shared/diagnostics/event";
import { type CopyIndex, eventCopy, type ReportCopy } from "./diagnostic-copies";
import type { Queries } from "./diagnostic-store";

// Standalone line waits and pre-grant stops are local, regardless of the job's later outcome.
const standalone = sql`provider IS NOT NULL AND json_extract(body, '$.detail.copy') IS NULL
	AND (type <> 'upload.waiting' OR json_extract(body, '$.detail.wait') IS NOT 'line')
	AND (type <> 'upload.failed' OR json_extract(body, '$.detail.reason') IS NOT 'cancelled')`;
const source = (provider = sql`provider`) =>
	sql`job_id || ':' || ${provider} || ':' || json_extract(body, '$.detail.position') || ':' || json_extract(body, '$.detail.copy')`;
const memberOf = (values: string[]) =>
	sql`IN (SELECT value FROM json_each(${JSON.stringify(values)}))`;

function numbered(groups: ReportCopy[], includeLocal = false) {
	// Narrow by the indexed job IDs before reading any JSON. In a log
	// filtered to one job, all assigned copies have the same provider.
	const actors = new Set<string>();
	const keys: string[] = [];
	for (const { assignment, sources } of groups) {
		actors.add(assignment.reserved_by);
		if (assignment.granted_to) actors.add(assignment.granted_to);
		keys.push(...sources);
	}
	const provider = includeLocal
		? sql`COALESCE(provider,${groups[0].assignment.provider})`
		: sql`provider`;
	return sql`job_id ${memberOf([...actors])} AND category = 'upload' AND ${source(provider)} ${memberOf(keys)}`;
}

export function logMembership(job: string, copies?: CopyIndex) {
	if (!copies?.size) return sql`job_id = ${job}`;
	return sql`((job_id = ${job} AND json_extract(body, '$.detail.copy') IS NULL)
		OR (${numbered([...new Set(copies.values())], true)}))`;
}

// A cancellation may have been pruned, dropped or settled during recovery.
// The durable outcome determines eligibility for the whole copy.
function eligible(copies: CopyIndex, jobs?: string[]) {
	const own = jobs ? sql`job_id ${memberOf(jobs)} AND ${standalone}` : standalone;
	const groups = [...new Set(copies.values())].filter(
		(group) => group.assignment.outcome !== "cancelled",
	);
	if (!groups.length) return own;
	return sql`((${own}) OR (${numbered(groups)}))`;
}

function where(...clauses: SQL[]) {
	return sql.join(clauses, sql` AND `);
}

export async function readEvents(db: Queries, clauses: SQL, ascending: boolean, limit: number) {
	const rows = await db.all<{ id: number; body: string }>(
		"read",
		sql`SELECT id, body FROM event WHERE ${clauses}
			ORDER BY id ${ascending ? sql`ASC` : sql`DESC`} LIMIT ${limit}`,
	);
	return rows.map(({ id, body }) => ({ ...(JSON.parse(body) as StoredEvent), id }));
}

export async function reportAnchor(
	db: Queries,
	copies: CopyIndex,
	job: string | undefined,
	id?: number,
) {
	const selection = id === undefined ? sql`level >= ${severity.warn}` : sql`id = ${id}`;
	return (
		await readEvents(db, where(eligible(copies, job ? [job] : undefined), selection), false, 1)
	)[0];
}

export async function reportableJobs(db: Queries, copies: CopyIndex, jobs: string[]) {
	const rows = await db.all<{ job_id: string; source: string | null }>(
		"read",
		sql`SELECT DISTINCT job_id, ${source()} AS source FROM event
			WHERE ${eligible(copies, jobs)} AND level >= ${severity.warn}`,
	);
	const found = new Set<string>();
	for (const row of rows) {
		if (row.source === null) found.add(row.job_id);
		else for (const job of copies.get(row.source)?.jobs ?? []) found.add(job);
	}
	return found;
}

export async function reportableIds(db: Queries, copies: CopyIndex, ids: number[]) {
	if (!ids.length) return [];
	const subset = sql.join(
		ids.map((id) => sql`${id}`),
		sql`, `,
	);
	const rows = await db.all<{ id: number }>(
		"read",
		sql`SELECT id FROM event WHERE ${eligible(copies)} AND id IN (${subset})`,
	);
	return rows.map(({ id }) => id);
}

export async function reportTimeline(
	db: Queries,
	copies: CopyIndex,
	anchor: DiagnosticEvent,
	limit: number,
) {
	const { job, request } = anchor.ids;
	if (!job && !request) return { first: anchor, terminal: undefined, earlier: [], count: 0 };

	const copy = eventCopy(copies, anchor);
	const scope = [standalone, sql`provider = ${anchor.provider}`];
	scope.push(job ? sql`job_id = ${job}` : sql`json_extract(body, '$.ids.request') = ${request}`);
	const position = job ? anchor.detail.position : undefined;
	if (typeof position === "number") {
		scope.push(sql`category = 'upload' AND json_extract(body, '$.detail.position') = ${position}`);
	}
	const matches = copy ? numbered([copy]) : where(...scope);
	const start =
		anchor.category === "upload"
			? (await readEvents(db, where(matches, sql`type = 'upload.started'`), true, 1))[0]
			: undefined;
	const first = start ?? (await readEvents(db, matches, true, 1))[0] ?? anchor;
	const terminal =
		anchor.category === "upload"
			? (
					await readEvents(
						db,
						where(matches, sql`type IN ('upload.failed', 'upload.succeeded')`),
						false,
						1,
					)
				)[0]
			: undefined;
	const older = where(matches, sql`id < ${anchor.id}`);
	// A stop during backoff or after receipt expiry has no transport handoff of its own.
	const lastRequest =
		anchor.type === "upload.failed" &&
		!anchor.http &&
		typeof anchor.detail.requestStartedAt !== "number" &&
		(typeof position === "number" || (!job && request))
			? (
					await readEvents(
						db,
						where(
							older,
							sql`type IN ('upload.attempt.failed', 'upload.succeeded')`,
							sql`(json_type(body, '$.detail.requestStartedAt') IN ('integer', 'real')
								OR json_type(body, '$.http') = 'object')`,
						),
						false,
						1,
					)
				)[0]
			: undefined;
	const [total] = await db.all<{ count: number }>(
		"read",
		sql`SELECT count(*) AS count FROM event WHERE ${older}`,
	);
	return {
		first,
		terminal,
		lastRequest,
		earlier: await readEvents(db, older, false, limit),
		count: total.count,
	};
}
