import { sql } from "drizzle-orm";
import { idleMs, lifetimeMs } from "../../../db/access-store";
import type { Installation } from "../../../db/installation";
import type { FileScope } from "../draft-review";
import { type Answer, invalid } from "./answer";

export const authenticated = (
	scope: FileScope,
	time: number,
) => sql`EXISTS(SELECT 1 FROM session JOIN owner ON session.owner_id=owner.id
		JOIN owner_security ON singleton=1 AND recovery_required=0
		WHERE digest=${scope.session} AND owner.id=1 AND username=${scope.owner}
		AND last_activity BETWEEN ${time - idleMs + 1} AND ${time} AND session.created_at BETWEEN ${time - lifetimeMs + 1} AND ${time})`;

export function createFileReplayer(db: Installation, now: () => number) {
	/** An identical replay of a claimed Review needs a live session and the exact binding. */
	return (scope: FileScope, id: string, binding: string, legacy?: () => string) => ({
		lookup: () =>
			db.use((tx) =>
				tx.get<{ binding: string; active: number }>(
					sql`SELECT binding,${authenticated(scope, now())} AS active FROM image_job WHERE id=${id} AND file_phase IS NOT NULL`,
				),
			),
		replay: (previous: { binding: string; active: number }): Answer =>
			previous.active && (previous.binding === binding || previous.binding === legacy?.())
				? { jobId: id }
				: invalid,
	});
}
