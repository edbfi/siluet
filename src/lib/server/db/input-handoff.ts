import { sql } from "drizzle-orm";
import { mediaBinding, signsMedia } from "../services/queue/contracts/media-input";
import {
	poyoBinding,
	poyoInputSeconds,
	poyoWireMatches,
	protectsPoyoInput,
} from "../services/queue/contracts/poyo-input";
import type { ImageJob } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import { availableReviewSignerIn, type reviewSignerIn } from "./review-signature";

type Tx = Pick<InstallationTransaction, "get">;
type Sign = Awaited<ReturnType<typeof reviewSignerIn>>;
type Claim = Pick<ImageJob, "provider" | "model" | "operation" | "contract" | "binding">;

const handoffSignsMedia = ({ provider, model, operation }: Claim) =>
	signsMedia({ provider, model, operation, route: "POST /v1/videos/generations" });

/**
 * The signer for this handoff, read before the send is marked. Null if the operation seals nothing
 * here, and undefined if the signing key cannot be read, so the request must not be sent.
 */
export async function handoffSigner(tx: Tx, claim: Claim): Promise<Sign | null | undefined> {
	if (!protectsPoyoInput(claim) && !handoffSignsMedia(claim)) return null;
	return availableReviewSignerIn(tx);
}

/** Called after marking the POST. Failures must roll back the marker. Only a
 * proven pre-transport stop may restore the accepted click in the undo transaction. */
export async function sealInputHandoff(
	tx: Tx,
	id: string,
	claim: Claim,
	request: { body: { model: string; input?: unknown }; business?: string },
	urls: readonly string[],
	sign: Sign | null,
	save?: number | null,
) {
	if (!sign) return;
	return handoffSignsMedia(claim)
		? sealMediaHandoff(tx, id, claim, request, sign, save)
		: sealPoyoHandoff(tx, id, claim, request.body, urls, sign);
}

// A hosted address exists only after its upload, so sign the filled request. The seal also covers the
// business ID and Save limit, so the row must still hold what this request was claimed with.
async function sealMediaHandoff(
	tx: Tx,
	id: string,
	claim: Claim,
	{ body, business }: { body: { model: string }; business?: string },
	sign: Sign,
	save: number | null | undefined,
) {
	if (!business || save === undefined) throw new Error("Invalid video handoff.");
	const job = await tx.get<ImageJob>(sql`SELECT * FROM image_job WHERE id=${id}
		AND binding=${claim.binding} AND contract IS ${claim.contract} AND provider=${claim.provider}
		AND model=${body.model} AND operation=${claim.operation} AND business_id=${business}
		AND save_seconds IS ${save} AND video_terms IS NOT NULL AND file_phase='editing'
		AND state='submitting' AND task_id IS NULL`);
	if (!job?.binding) throw new Error("Video handoff changed.");
	const accepted = job.binding;
	const proof = mediaBinding(sign, job, accepted, body);
	const replace = async (tx: Tx, previous: string, next: string) => {
		const changed = await tx.get(sql`UPDATE image_job SET binding=${next}
			WHERE id=${id} AND binding=${previous} AND file_phase='editing'
			AND state='submitting' AND task_id IS NULL RETURNING id`);
		if (!changed) throw new Error("Video handoff changed.");
	};
	await replace(tx, accepted, proof);
	return (undo: Tx) => replace(undo, proof, accepted);
}

async function sealPoyoHandoff(
	tx: Tx,
	id: string,
	claim: Claim,
	body: { model: string; input?: unknown },
	urls: readonly string[],
	sign: Sign,
) {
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
	const proof = poyoBinding(sign, id, contract, binding, urls);
	await replace(tx, binding, proof);
	return (undo: Tx) => replace(undo, proof, binding);
}
