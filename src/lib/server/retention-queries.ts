import { createHash } from "node:crypto";
import { type SQL, sql } from "drizzle-orm";
import type { CleanupPreview, RetentionKind } from "../core/retention";
import { outsideDraft } from "./jobs/attachments";
import { list } from "./jobs/table";
import type { Connection } from "./storage/storage";

// Saving, unanswered submissions and charges are still work, even after a provider says it is
// finished. A continued task can still need the earlier request to check a reply for quotations.
// Unary + keeps Turso from choosing a state or kind scan over a small page of IDs.
const settled = sql`ended_at IS NOT NULL AND charge_at IS NULL
	AND +state IN ('done','failed','not-sent','continued')`;
const finished = sql`${settled}
	AND (j.claimed_by IS NULL OR NOT EXISTS (
		WITH RECURSIVE chain(id) AS (
			SELECT j.claimed_by UNION ALL
			SELECT claimed_by FROM job JOIN chain ON job.id=chain.id WHERE claimed_by IS NOT NULL
		)
		SELECT 1 FROM job JOIN chain ON job.id=chain.id WHERE NOT (${settled})
	))`;

/** One row per copy. Without a cutoff, include what is still in use in Storage. */
export function copies(kind: RetentionKind, now: number, cutoff?: number, ids?: string[]) {
	const within = (id: SQL) => (ids ? sql`AND ${id} IN (${list(ids)})` : sql``);
	switch (kind) {
		case "events":
			return sql`SELECT id AS seq, id, length(CAST(message || detail AS BLOB)) AS bytes FROM event
				WHERE ${cutoff === undefined ? sql`1` : sql`at<=${cutoff}`}`;
		case "prompts":
			return sql`SELECT j.seq, j.id, j.request_bytes AS bytes FROM job j
				WHERE j.request_kept=1 ${within(sql`j.id`)}
				${cutoff === undefined ? sql`` : sql`AND ${finished} AND j.ended_at<=${cutoff}`}`;
		case "inputs":
			return sql`SELECT a.rowid AS seq, a.id, a.size AS bytes FROM attachment a
				WHERE a.state='stored' ${within(sql`a.id`)}
				AND EXISTS (SELECT 1 FROM job_attachment WHERE attachment=a.id AND kept=1)
				${
					cutoff === undefined
						? sql``
						: sql`AND ${outsideDraft(sql`a.id`, now)}
					AND NOT EXISTS (SELECT 1 FROM job_attachment link JOIN job j ON j.id=link.job
						WHERE link.attachment=a.id AND (NOT (${finished})
							OR (link.kept=1 AND j.ended_at>${cutoff})))`
				}`;
		case "images":
		case "videos":
			return sql`SELECT a.seq, a.id, a.size+coalesce(a.preview,0) AS bytes FROM asset a
				WHERE a.missing=0 AND ${ids ? sql`+a.kind` : sql`a.kind`}=${kind === "images" ? "image" : "video"} ${within(sql`a.id`)}
				${
					cutoff === undefined
						? sql``
						: sql`AND a.saved_at<=${cutoff}
					AND (a.job IS NULL OR EXISTS (SELECT 1 FROM job j WHERE j.id=a.job AND ${finished}))`
				}`;
	}
}

/** The same count and size can refer to different files. Hash just the IDs in bounded pages. */
async function review(db: Pick<Connection, "get">, items: SQL) {
	const hash = createHash("sha256");
	const limit = 1024;
	let count = 0;
	let bytes = 0;
	let after = 0;
	for (;;) {
		const page = await db.get<{ n: number; last: number; ids: string; size: number }>(
			sql`SELECT count(*) AS n, max(seq) AS last, group_concat(id) AS ids, sum(bytes) AS size
				FROM (${items} AND seq>${after} ORDER BY seq LIMIT ${limit})`,
		);
		if (!page?.n) break;
		hash.update(page.ids).update(",");
		count += page.n;
		bytes += page.size;
		after = page.last;
		if (page.n < limit) break;
	}
	return { count, bytes, revision: hash.digest("base64url") };
}

/** Count each completed request only once, even when both its image and mask will go. */
export async function measure(
	db: Pick<Connection, "get">,
	kind: RetentionKind,
	now: number,
	cutoff?: number,
): Promise<CleanupPreview> {
	const items = copies(kind, now, cutoff);
	if (cutoff === undefined) {
		const totals = await db.get<{ count: number; bytes: number }>(sql`SELECT count(*) AS count,
			coalesce(sum(bytes),0) AS bytes FROM (${items})`);
		return { count: totals?.count ?? 0, bytes: totals?.bytes ?? 0, repeats: 0, revision: "" };
	}
	const totals = await review(db, items);
	let repeats = 0;
	if (totals.count && (kind === "prompts" || kind === "inputs")) {
		const affected =
			kind === "prompts"
				? items
				: sql`SELECT job AS id FROM job_attachment WHERE kept=1
				AND attachment IN (SELECT id FROM (${items}))`;
		const row = await db.get<{ n: number }>(sql`SELECT count(*) AS n FROM job j
			WHERE j.id IN (SELECT id FROM (${affected}))
				AND j.state='done' AND j.continues IS NULL AND j.request_kept=1
				AND NOT EXISTS (SELECT 1 FROM job_attachment link JOIN attachment a ON link.attachment=a.id
					WHERE link.job=j.id AND (link.kept=0 OR a.state<>'stored'))`);
		repeats = row?.n ?? 0;
	}
	return { ...totals, repeats };
}
