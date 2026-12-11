import { type SQL, sql } from "drizzle-orm";
import { type DiagnosticEvent, type StoredEvent, severity } from "../../shared/diagnostics/event";
import type { Queries } from "./diagnostic-store";

// Uploads 2's Diagnostics amendment (#199, SPEC-diagnostics.md) defines the Jobs link and
// no-provider-problem state. Numbered-copy reports depend on its future durable assignment
// lookup for membership and pre-grant cancellation. Until then, scope reports to single jobs.
const eligible = sql`provider IS NOT NULL
	AND category NOT IN ('app', 'diagnostics', 'staging')
	AND json_extract(body, '$.detail.copy') IS NULL`;
const problem = sql`${eligible} AND level >= ${severity.warn}`;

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

export async function reportAnchor(db: Queries, job: string | undefined, id?: number) {
	const membership = job === undefined ? sql`1` : sql`job_id = ${job}`;
	const selection = id === undefined ? problem : where(eligible, sql`id = ${id}`);
	return (await readEvents(db, where(membership, selection), false, 1))[0];
}

export async function reportableJobs(db: Queries, jobs: string[]) {
	// Jobs history can grow over time. Bind the requested IDs as one parameter.
	const rows = await db.all<{ job_id: string }>(
		"read",
		sql`SELECT DISTINCT job_id FROM event
			WHERE job_id IN (SELECT value FROM json_each(${JSON.stringify(jobs)})) AND ${problem}`,
	);
	return new Set(rows.map(({ job_id }) => job_id));
}

export async function reportableIds(db: Queries, ids: number[]) {
	if (!ids.length) return [];
	const subset = sql.join(
		ids.map((id) => sql`${id}`),
		sql`, `,
	);
	const rows = await db.all<{ id: number }>(
		"read",
		sql`SELECT id FROM event WHERE ${eligible} AND id IN (${subset})`,
	);
	return rows.map(({ id }) => id);
}

export async function reportTimeline(db: Queries, anchor: DiagnosticEvent, limit: number) {
	const { job, request } = anchor.ids;
	if (!job && !request) return { first: anchor, terminal: undefined, earlier: [], count: 0 };

	const scope = [eligible, sql`provider = ${anchor.provider}`];
	scope.push(job ? sql`job_id = ${job}` : sql`json_extract(body, '$.ids.request') = ${request}`);
	const position = job ? anchor.detail.position : undefined;
	if (typeof position === "number") {
		scope.push(sql`category = 'upload' AND json_extract(body, '$.detail.position') = ${position}`);
	}
	const matches = where(...scope);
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
	// A stop during backoff or after receipt expiry has no HTTP response of its own.
	const lastRequest =
		anchor.type === "upload.failed" &&
		!anchor.http &&
		(typeof position === "number" || (!job && request))
			? (
					await readEvents(
						db,
						where(
							older,
							sql`type IN ('upload.attempt.failed', 'upload.succeeded') AND json_type(body, '$.http') = 'object'`,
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
