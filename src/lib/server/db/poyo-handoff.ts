import { sql } from "drizzle-orm";
import {
	poyoBinding,
	poyoInputSeconds,
	poyoWireMatches,
	protectsPoyoInput,
} from "../services/queue/contracts/poyo-input";
import type { ImageJob } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import { reviewSignerIn } from "./review-signature";

type Tx = Pick<InstallationTransaction, "get">;
type Claim = Pick<ImageJob, "provider" | "model" | "operation" | "contract" | "binding">;

/** Called after marking the POST. Failures must roll back the marker. Only a
 * proven pre-transport stop may restore the accepted click in the undo transaction. */
export async function sealPoyoHandoff(
	tx: Tx,
	id: string,
	claim: Claim,
	body: { model: string; input?: unknown },
	urls: readonly string[],
) {
	if (!protectsPoyoInput(claim)) return;
	const { binding, contract, model, operation, provider } = claim;
	const key = contract && JSON.parse(contract)?.operationKey;
	if (
		!contract ||
		!binding ||
		model !== body.model ||
		key?.model !== model ||
		key.operation !== operation ||
		key.provider !== provider
	)
		throw new Error("Invalid Poyo video handoff.");

	const seconds = poyoInputSeconds(key);
	if (seconds !== undefined && !poyoWireMatches(key, body.input, urls))
		throw new Error("Poyo video inputs changed.");

	const replace = async (tx: Tx, previous: string, next: string) => {
		const changed = await tx.get(sql`UPDATE image_job SET binding=${next}
			WHERE id=${id} AND binding=${previous} AND file_phase='editing'
			AND state='submitting' AND task_id IS NULL AND contract=${contract}
			AND provider=${provider} AND model=${model} AND operation=${operation}
			AND file_references=${urls.length}
			${seconds === undefined ? sql`` : sql`AND save_seconds=${seconds}`} RETURNING id`);
		if (!changed) throw new Error("Poyo video handoff changed.");
	};
	const proof = poyoBinding(await reviewSignerIn(tx), id, contract, binding, urls);
	await replace(tx, binding, proof);
	return (undo: Tx) => replace(undo, proof, binding);
}
