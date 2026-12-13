import { sql } from "drizzle-orm";
import type { CopySummary } from "../../shared/jobs/history";
import { type CopyKey, type DraftCopy, draftMembership } from "./draft-batch";
import type { FileSlotRow } from "./file-attempt";
import type { InstallationTransaction } from "./installation";

export function copySummary(c: DraftCopy): CopySummary {
	return {
		file: c.file,
		copy: c.copy,
		outcome: c.outcome,
		retired: c.retired,
		replacement: c.replacement,
		attempts: c.attempts,
		uncertain: c.uncertain,
		retriesUsed: c.retries_used,
		grantedTo: c.granted_to,
		grantedAt: c.granted_at,
		firstTryAt: c.first_try_at,
		settledAt: c.settled_at,
		expiresAt: c.expires_at,
	};
}

/** The file list and its attempt counts have one row per transfer. Preserve
 * every ordered position in the assignment, including gaps for public links. */
export async function assignedFiles(
	tx: Pick<InstallationTransaction, "all">,
	ids: readonly string[],
) {
	const rows = await tx.all<
		DraftCopy & { job_id: string; position: number; authorized: number; used: number }
	>(sql`
 SELECT m.job_id,s.position,s.authorized,m.handoff_at IS NOT NULL AS used,c.*
 FROM json_each(${JSON.stringify(ids)}) AS selected CROSS JOIN draft_member m CROSS JOIN draft_slot s CROSS JOIN draft_copy c
 WHERE m.job_id=CAST(selected.value AS TEXT)
 AND s.batch_id=m.batch_id AND s.member=m.position
 AND c.batch_id=s.batch_id AND c.file=s.file AND c.copy=s.copy
 ORDER BY m.job_id,s.file,s.position`);
	const files: FileSlotRow[] = [];
	for (const c of rows) {
		const last = files.at(-1);
		if (last?.job_id === c.job_id && last.position === c.file) {
			last.assignment?.positions.push(c.position);
			continue;
		}
		const outcome =
			c.outcome === "reserved" || c.outcome === "cancelled" || c.outcome === "granted"
				? "unsent"
				: c.outcome;
		files.push({
			job_id: c.job_id,
			position: c.file,
			outcome,
			attempts: c.attempts,
			uncertain: c.uncertain,
			assignment: {
				...copySummary(c),
				batch: c.batch_id,
				positions: [c.position],
				authorized: !!c.authorized,
				used: !!c.used,
			},
		});
	}
	return files;
}

export async function draftSize(tx: Pick<InstallationTransaction, "all" | "get">, batch: string) {
	return (
		(
			await tx.get<{ position: number }>(
				sql`SELECT position FROM draft_member WHERE batch_id=${batch} ORDER BY position DESC LIMIT 1`,
			)
		)?.position ?? 0
	);
}

export async function copyTotals(tx: Pick<InstallationTransaction, "all" | "get">, key: CopyKey) {
	const counts = await tx.get<{
		assigned: number;
		used: number;
	}>(sql`SELECT COUNT(*) AS assigned,COUNT(m.handoff_at) AS used
 FROM draft_slot s INDEXED BY draft_copy_members CROSS JOIN draft_member m
 WHERE s.batch_id=${key.batch} AND s.file=${key.file} AND s.copy=${key.copy} AND s.position=s.file
 AND m.batch_id=s.batch_id AND m.position=s.member`);
	return counts?.assigned ? counts : null;
}

export async function memberNavigation(
	tx: Pick<InstallationTransaction, "all" | "get">,
	job: string,
) {
	const member = await draftMembership(tx, job);
	if (!member) return null;
	const { batch_id: batch, position } = member;
	const neighbours = await tx.all<{ job_id: string; position: number }>(sql`
 SELECT job_id,position FROM draft_member WHERE batch_id=${batch} AND position IN (${position - 1},${position + 1})`);
	return {
		batch,
		position,
		total: await draftSize(tx, batch),
		previous: neighbours.find((row) => row.position < position)?.job_id ?? null,
		next: neighbours.find((row) => row.position > position)?.job_id ?? null,
	};
}

export async function copyCount(tx: Pick<InstallationTransaction, "get">, batch: string) {
	const row = await tx.get<{ total: number }>(
		sql`SELECT COUNT(*) AS total FROM draft_copy WHERE batch_id=${batch}`,
	);
	return row?.total ?? 0;
}
