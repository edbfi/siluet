import { sql } from "drizzle-orm";
import type { MemberOutcome, SetSummary } from "../../../shared/gallery/image-set";
import type { Installation } from "../../db/installation";

/** Each committed set's counts and per-position outcomes, for Jobs. */
export async function savedSets({ use }: Pick<Installation, "use">) {
	const rows = await use((db) =>
		db.all<{
			job_id: string;
			requested: number;
			delivered: number;
			position: number;
			state: MemberOutcome["state"];
			reason: string | null;
		}>(sql`SELECT g.job_id, g.requested, g.delivered, m.position, m.state, m.reason
			FROM gallery_image g JOIN gallery_member m ON m.job_id=g.job_id AND m.set_attempt=g.set_attempt
			WHERE g.state!='deleting' ORDER BY g.job_id, m.position`),
	);
	const sets = new Map<string, SetSummary>();
	for (const row of rows) {
		let set = sets.get(row.job_id);
		if (!set) {
			set = { requested: row.requested, delivered: row.delivered, saved: 0, members: [] };
			sets.set(row.job_id, set);
		}
		if (row.state === "saved") set.saved++;
		set.members.push(
			(row.state === "saved"
				? { position: row.position, state: row.state }
				: { position: row.position, state: row.state, reason: row.reason }) as MemberOutcome,
		);
	}
	return sets;
}
