import { createHmac } from "node:crypto";
import { sql } from "drizzle-orm";
import type { InstallationTransaction } from "./installation";

export async function reviewSignerIn(db: Pick<InstallationTransaction, "get">) {
	const sign = await availableReviewSignerIn(db);
	if (!sign) throw new Error("Review signing key unavailable.");
	return sign;
}

/** Missing or malformed key material cannot authenticate a claim. Query failures propagate. */
export async function availableReviewSignerIn(db: Pick<InstallationTransaction, "get">) {
	const stored = await db.get<{ secret: string }>(
		sql`SELECT secret FROM image_review_key WHERE singleton=1`,
	);
	if (typeof stored?.secret !== "string" || !/^[0-9a-f]{64}$/i.test(stored.secret)) return;
	const key = Buffer.from(stored.secret, "hex");
	return (...fields: unknown[]) =>
		createHmac("sha256", key).update(JSON.stringify(fields)).digest("hex");
}

/** Acknowledgement is the first point at which the task is known. Bind it to
 * the existing seal in the same transaction, without changing replay identity. */
export async function bindOriginalTask(
	tx: InstallationTransaction,
	contract: string,
	taskId: string,
	sharedRecordedAt?: number,
) {
	let claim: { seal?: unknown } | null;
	try {
		claim = JSON.parse(contract);
	} catch {
		return contract;
	}
	if (typeof claim?.seal !== "string") return contract;
	const sign = await reviewSignerIn(tx);
	if (sharedRecordedAt !== undefined)
		return JSON.stringify({
			...claim,
			taskSeal: sign("shared-single-video-task-v1", claim.seal, taskId, sharedRecordedAt),
		});
	return JSON.stringify({ ...claim, taskSeal: sign("original-task-v1", claim.seal, taskId) });
}
