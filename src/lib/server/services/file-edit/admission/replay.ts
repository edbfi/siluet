import { sql } from "drizzle-orm";
import { idleMs, lifetimeMs } from "../../../db/access-store";
import type { ImageJob } from "../../../db/image-job-store";
import type { Installation } from "../../../db/installation";
import { acceptedMediaClick } from "../../queue/contracts/media-input";
import { isPoyoInput, poyoAccepted } from "../../queue/contracts/poyo-input";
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
	return (
		scope: FileScope,
		id: string,
		binding: string,
		legacy?: () => string,
		videoKey?: Parameters<typeof poyoAccepted>[2],
	) => ({
		lookup: () =>
			db.use(async (tx) => {
				const row = await tx.get<
					Pick<ImageJob, "provider" | "model" | "operation"> & {
						binding: string;
						active: number;
					}
				>(
					sql`SELECT provider,model,operation,binding,${authenticated(scope, now())} AS active
						FROM image_job WHERE id=${id} AND file_phase IS NOT NULL`,
				);
				if (!row) return;
				// A staged click gains its delivery proof only at the model handoff.
				const accepted =
					videoKey && isPoyoInput(videoKey)
						? poyoAccepted(row.binding, row, videoKey)
						: acceptedMediaClick(row.binding);
				return { binding: accepted ?? "", active: row.active };
			}),
		replay: (previous: { binding: string; active: number }): Answer =>
			previous.active && (previous.binding === binding || previous.binding === legacy?.())
				? { jobId: id }
				: invalid,
	});
}
