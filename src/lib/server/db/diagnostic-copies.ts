import { sql } from "drizzle-orm";
import type { DiagnosticProvider, StoredEvent } from "../../shared/diagnostics/event";
import type { DraftCopy } from "./draft-batch";
import type { Installation } from "./installation";

type Assignment = Pick<
	DraftCopy,
	| "file"
	| "copy"
	| "reserved_by"
	| "granted_to"
	| "outcome"
	| "uncertain"
	| "replacement"
	| "retries_used"
> & {
	job: string;
	position: number;
	provider: DiagnosticProvider;
};
export type ReportCopy = {
	assignment: Assignment;
	sources: Set<string>;
	jobs: Set<string>;
};
export type CopyIndex = Map<string, ReportCopy>;

// Matches the projection in diagnostic-reports. All four fields have closed
// shapes. No batch, media or credential identity goes into the event store.
function source(job: string, provider: DiagnosticProvider, position: number, copy: number) {
	return `${job}:${provider}:${position}:${copy}`;
}

export function eventCopy(index: CopyIndex, event: StoredEvent) {
	const { position, copy } = event.detail;
	if (!event.ids.job || !event.provider || typeof position !== "number" || typeof copy !== "number")
		return;
	return index.get(source(event.ids.job, event.provider, position, copy));
}

/** Resolve outside the diagnostics queue. The reservation and grant each
 * identify one member, so a report never has to read every sharer. Claims
 * enforce identical slot-to-file mappings for all members of the batch. */
export async function diagnosticCopies(
	installation: Pick<Installation, "use"> | undefined,
	jobs: string[],
) {
	const index: CopyIndex = new Map();
	if (!installation || !jobs.length) return index;
	const rows = await installation.use((tx) =>
		tx.all<Assignment>(sql`
		SELECT m.job_id AS job,j.provider,s.position,s.file,s.copy,c.reserved_by,c.granted_to,
			c.outcome,c.uncertain,c.replacement,c.retries_used
		FROM draft_member m CROSS JOIN image_job j CROSS JOIN draft_slot s CROSS JOIN draft_copy c
		WHERE m.job_id IN (SELECT value FROM json_each(${JSON.stringify(jobs)}))
		AND j.id=m.job_id AND s.batch_id=m.batch_id AND s.member=m.position
		AND c.batch_id=s.batch_id AND c.file=s.file AND c.copy=s.copy`),
	);
	const copies = new Map<string, ReportCopy>();
	for (const row of rows) {
		const { job, provider, position, file, copy, reserved_by, granted_to } = row;
		const key = source(reserved_by, provider, file, copy);
		const group = copies.get(key) ?? {
			assignment: row,
			sources: new Set<string>(),
			jobs: new Set<string>(),
		};
		copies.set(key, group);
		group.jobs.add(job);
		for (const actor of [reserved_by, granted_to]) {
			if (!actor) continue;
			const id = source(actor, provider, position, copy);
			group.sources.add(id);
			index.set(id, group);
		}
	}
	return index;
}
