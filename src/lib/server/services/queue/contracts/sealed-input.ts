import { isWan26Generation } from "../../../../shared/media-catalog/toapis-wan26";
import type { ImageJob } from "../../../db/image-job-store";
import type { InstallationTransaction } from "../../../db/installation";
import { availableReviewSignerIn } from "../../../db/review-signature";
import { contractC2Colour } from "../c2-contract";
import { contractReader, contractRecovery } from "../contract";
import type { reviewSigner } from "../review-signature";
import { distinctFrameOutput, requiresInputProof } from "./frame-input";
import { signsMedia } from "./media-input";
import { isPoyoInput, videoInputGuard } from "./poyo-input";

export type Sign = Awaited<ReturnType<typeof reviewSigner>>;
type Read = Pick<InstallationTransaction, "get">;
type JobKey = { provider: string; model: string | null; operation: string | null };

/** Operations whose job seals what it sent, so that a returned input is never taken for the result. */
export const sealsInput = (key: Parameters<typeof isPoyoInput>[0]) =>
	isPoyoInput(key) || signsMedia(key) || requiresInputProof(key) || isWan26Generation(key);

/** The same for a claimed job, which records no route. */
export const jobSealsInput = ({ provider, model, operation }: JobKey) =>
	sealsInput({
		provider: provider === "poyo" ? "poyo" : "toapis",
		model: model ?? "",
		operation: operation ?? "",
		route: provider === "poyo" ? "POST /api/generate/submit" : "POST /v1/videos/generations",
	});

/** The server's own sentence, because a new Review alone would be refused again. */
export const signingKeyRefusal = {
	error: "signing-key",
	refused:
		"Nothing was sent. Siluet’s signing key changed or cannot be read. Restart Siluet, then review the request again.",
} as const;

/**
 * The signer for a new claim. Siluet reads the signing key once at startup, but every later check
 * reads it again. A seal made with a key that has since been lost, damaged or replaced could never be
 * checked, and the paid result would be withheld. Such a claim gets no signer and must be refused
 * before anything is sent. `reviewed` signs the accepted Review.
 */
export async function claimSigner(
	tx: Read,
	started: Sign,
	seals: boolean,
	reviewed: (sign: Sign) => string,
) {
	if (!seals) return started;
	const current = await availableReviewSignerIn(tx);
	return current && reviewed(current) === reviewed(started) ? current : undefined;
}

/**
 * Whether the current signing key can still check this job's seal, read where its send is recorded.
 * Never ask after the send: a paid request keeps its task whatever happens to the key.
 */
export async function keepsSeal(tx: Read, job: ImageJob) {
	const c2 = contractReader(job.contract, "video", job.provider, job) === "c2";
	if (!c2 && !jobSealsInput(job)) return true;
	const sign = await availableReviewSignerIn(tx);
	if (!sign) return false;
	if (c2) return contractC2Colour(sign, job) !== undefined;
	const guard = videoInputGuard(job, sign);
	if (guard) return !!guard.distinctOutput;
	const frame = contractRecovery(job.contract)?.frameInput;
	// A job without a seal has nothing to lose.
	return !frame || !!distinctFrameOutput(sign, job.id, frame.key, frame.proof, frame.references);
}
