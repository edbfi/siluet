import { sql, TransactionRollbackError } from "drizzle-orm";
import { fileDispatchLimit } from "../../shared/activity/activity";
import type { ProviderId } from "../../shared/providers/connections";
import { type PreGrantStop, stopWaitingFileJob, waitingFileJob } from "./file-attempt";
import { markWalletOverlap } from "./image-batch-store";
import type { Installation, InstallationTransaction } from "./installation";
import { submitCooldown } from "./provider-gate";
import { originalWorkEnabled } from "./set-retry";
import { localSubmitHold, storedSubmitHold } from "./submit-holds";

const currentKey = sql`EXISTS(SELECT 1 FROM provider_credential AS key
	WHERE key.provider=image_job.provider AND key.revision=image_job.revision AND key.ciphertext IS NOT NULL)`;

/** Live places include model handoff and remain charged until the dispatcher drops the key. */
export async function fileDispatchFull(tx: Pick<InstallationTransaction, "get">, owner: string) {
	const row = await tx.get<{ used: number }>(sql`SELECT COUNT(*) AS used FROM image_job
		WHERE file_dispatch_place=1 AND file_owner=${owner}`);
	return (row?.used ?? 0) >= fileDispatchLimit;
}

// Only shutdown rolls back a grant or Leave. Let storage failures propagate.
const onShutdown =
	<const T>(result: T) =>
	(error: unknown) => {
		if (error instanceof TransactionRollbackError) return result;
		throw error;
	};

export function fileDispatchStore({ use, id: installation }: Installation, owner: string) {
	return {
		waiting() {
			return use(async (tx) => {
				const queue = await tx.all<{
					id: string;
					provider: ProviderId;
					current: number;
					closed: number;
					until: number;
				}>(sql`
					SELECT image_job.id, image_job.provider, ${currentKey} AS current,
						NOT ${originalWorkEnabled} AS closed, ${storedSubmitHold} AS until
					FROM image_job LEFT JOIN provider_gate ON provider_gate.provider=image_job.provider
					WHERE ${waitingFileJob(owner)} ORDER BY image_job.created_at, image_job.rowid`);
				for (const job of queue)
					job.until = Math.max(job.until, localSubmitHold(installation, job.provider));
				return queue;
			});
		},
		grant(id: string, provider: ProviderId, now: () => number, closing: () => boolean) {
			return use((db) =>
				db.transaction(
					async (tx) => {
						const until = await submitCooldown(tx, provider);
						const time = now();
						if (until > time || closing()) return false;
						const won = await tx.get(sql`UPDATE image_job
						SET file_phase='claimed', phase_changed_at=${time}, updated_at=${time},
							dispatch_started_at=${time}, wallet_open=${Number(provider === "poyo")}
						WHERE id=${id} AND ${currentKey} AND ${originalWorkEnabled} AND ${waitingFileJob(owner)} AND rowid=(
							SELECT rowid FROM image_job WHERE ${waitingFileJob(owner)} AND provider=${provider}
							ORDER BY created_at, rowid LIMIT 1
						) RETURNING id`);
						if (won && provider === "poyo") await markWalletOverlap(tx, time);
						if (closing()) tx.rollback();
						return !!won;
					},
					{ behavior: "immediate" },
				),
			).catch(onShutdown(false));
		},
		stopWaiting(id: string, stop: Exclude<PreGrantStop, "cancelled">, now: number) {
			return use((db) =>
				db.transaction((tx) => stopWaitingFileJob(tx, id, owner, stop, now), {
					behavior: "immediate",
				}),
			);
		},
		leave(id: string, now: () => number, closing: () => boolean) {
			return use((db) =>
				db.transaction(
					async (tx) => {
						if (closing()) return "closing";
						const left = await stopWaitingFileJob(tx, id, owner, "cancelled", now());
						if (closing()) tx.rollback();
						if (left) return left;
						const started = await tx.get(sql`SELECT 1 FROM image_job
						WHERE id=${id} AND file_owner=${owner} AND dispatch_started_at IS NOT NULL`);
						if (closing()) return "closing";
						return started ? "started" : "unavailable";
					},
					{ behavior: "immediate" },
				),
			).catch(onShutdown("closing"));
		},
		release(id: string) {
			return use((tx) =>
				tx.run(sql`UPDATE image_job SET file_dispatch_place=0
				WHERE id=${id} AND file_owner=${owner} AND file_dispatch_place=1
					AND state<>'submitting'`),
			);
		},
	};
}
