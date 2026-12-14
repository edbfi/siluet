import { timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { galleryProfile } from "../../../../shared/gallery/limits";
import { queueRevision } from "../../../../shared/media-catalog/image-queue";
import { type ImageJob, isVideoJob } from "../../../db/image-job-store";
import type { CaptureBudget } from "../../gallery/capture";
import { freeSpaceFloor } from "../../media-staging/disk-space";
import { imageJobTerms } from "../contract";
import type { LiveRequest } from "../request";
import type { reviewSigner } from "../review-signature";

const MiB = 1024 * 1024;
// Match the offline Gallery trial exactly. Changing a measurement budget does not qualify it.
const qualifiedRevision = "ecfa1803c30eb12678cc86fac18a51e5ce5fd697";
const capture = { bytes: 512 * MiB, headersMs: 60_000, stallMs: 30_000, totalMs: 600_000 };
const key = {
	provider: "poyo",
	model: "seedream-5.5",
	route: "POST /api/generate/submit",
	operation: "text-to-image",
} as const;
const settings = {
	size: "1:1",
	resolution: "2K",
	background: "auto",
	output_format: "png",
	enable_safety_checker: false,
} as const;

// These are part of seedream-original-v1, even when shared Gallery defaults change.
const freeBytes = 512 * MiB;
const preview = {
	pixels: 20_000_000,
	verificationPixels: 25_000_000,
	pngPixels: 20_000_000,
	pngVerificationPixels: 25_000_000,
	edge: 16_384,
	bytes: 80 * MiB,
	verifySeconds: 5,
};

function compatible(limits?: CaptureBudget) {
	const {
		headersMs: _headers,
		totalMs: _total,
		...profile
	} = galleryProfile(key.provider, key.model, key.operation);
	return (
		freeSpaceFloor === BigInt(freeBytes) &&
		isDeepStrictEqual(preview, profile) &&
		isDeepStrictEqual(limits, capture)
	);
}

/** Only the prompt varies in the qualified request. It stays out of the stored contract. */
export function seedreamDeliveryContract(live: LiveRequest, limits: CaptureBudget) {
	if (
		queueRevision !== qualifiedRevision ||
		live.count !== 1 ||
		live.retryLimit !== 0 ||
		!compatible(limits) ||
		!isDeepStrictEqual(live.entry.key, key) ||
		!isDeepStrictEqual(live.request.body, {
			model: key.model,
			input: { prompt: live.input.prompt, ...settings },
		})
	)
		return;
	return qualifiedContract();
}

function qualifiedContract() {
	const file = capture.bytes / MiB;
	const notice = [
		"Expect one 2K square PNG. Poyo.ai may charge even if Save fails.",
		`Allow up to ${file} MiB for the original and another ${file} MiB for each local export. Keep an additional ${freeBytes / MiB} MiB free.`,
		`Preview requires a verified image up to ${preview.bytes / MiB} MiB and ${preview.pngPixels / 1_000_000} megapixels. You can export the saved original from Jobs even if the preview is unavailable.`,
	].join(" ");
	return {
		...imageJobTerms(key, null, settings.output_format),
		revision: qualifiedRevision,
		delivery: {
			revision: "seedream-original-v1",
			settings,
			outputs: 1,
			capture,
			exportBytes: capture.bytes,
			freeBytes,
			preview,
			notice,
		},
	};
}

export function originalClaim(
	sign: Awaited<ReturnType<typeof reviewSigner>>,
	id: string,
	revision: number,
	binding: string,
	contract: ReturnType<typeof qualifiedContract>,
) {
	return JSON.stringify({
		...contract,
		seal: sign("original-claim-v1", id, revision, binding, contract),
	});
}

// A missing or stripped contract must not look like a legacy measurement job.
const prefix = "original-v1:";
export const originalBinding = (binding: string) => prefix + binding;

type Claim = ImageJob & { binding?: string };

/** A changed binding or stripped contract alone must never select legacy Save. */
export function hasOriginalClaim(job: Claim) {
	if (job.binding?.startsWith("original-")) return true;
	if (!job.contract) return false;
	try {
		return Object.hasOwn(JSON.parse(job.contract), "delivery");
	} catch {
		return false;
	}
}

/** The offline guard still measures unrelated paths. Only a qualified Seedream claim
 * needs the persisted profile, authenticated without the provider credential. */
export async function permitsCapture(
	job: Claim,
	limits: CaptureBudget | undefined,
	signer: () => ReturnType<typeof reviewSigner>,
) {
	const { binding, contract } = job;
	if (
		!contract ||
		!binding?.startsWith(prefix) ||
		!/^[0-9a-f]{64}$/.test(binding.slice(prefix.length)) ||
		isVideoJob(job) ||
		job.batch_id !== null ||
		job.file_phase !== null ||
		job.provider !== key.provider ||
		job.model !== key.model ||
		job.operation !== key.operation ||
		!compatible(limits)
	)
		return false;
	// Reconstruct from the qualified pin, even after a later catalog refresh.
	const expected = Buffer.from(
		originalClaim(await signer(), job.id, job.revision, binding, qualifiedContract()),
	);
	const stored = Buffer.from(contract);
	return stored.length === expected.length && timingSafeEqual(stored, expected);
}
