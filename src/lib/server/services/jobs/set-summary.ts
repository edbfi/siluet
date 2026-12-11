import { sql } from "drizzle-orm";
import type { MemberOutcome, SetSummary } from "../../../shared/gallery/image-set";
import { activitySetRevision } from "../../db/gallery-set";
import type { StudioDatabase } from "../../db/installation";

/** Each saved set's committed revision, counts and per-position outcomes, for Jobs. */
export async function savedSets(db: Pick<StudioDatabase, "all">) {
	const rows = await db.all<{
		job_id: string;
		set_attempt: string;
		requested: number;
		delivered: number;
		position: number;
		state: MemberOutcome["state"];
		reason: string | null;
	}>(sql`SELECT g.job_id, g.set_attempt, g.requested, g.delivered, m.position, m.state, m.reason
			FROM gallery_image g JOIN gallery_member m ON m.job_id=g.job_id AND m.set_attempt=g.set_attempt
			WHERE g.state='saved' ORDER BY g.job_id, m.position`);
	const sets = new Map<string, { revision: string; summary: SetSummary }>();
	for (const row of rows) {
		let set = sets.get(row.job_id);
		if (!set) {
			set = {
				revision: activitySetRevision(row.set_attempt),
				summary: { requested: row.requested, delivered: row.delivered, saved: 0, members: [] },
			};
			sets.set(row.job_id, set);
		}
		if (row.state === "saved") set.summary.saved++;
		set.summary.members.push(
			(row.state === "saved"
				? { position: row.position, state: row.state }
				: { position: row.position, state: row.state, reason: row.reason }) as MemberOutcome,
		);
	}
	return sets;
}
