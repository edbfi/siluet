import { isExtMediaJob, isExtMixed } from "#lib/shared/media-catalog/seedance-ext.ts";
import { wanMediaAddress } from "../../../../shared/media-catalog/toapis-wan26";
import type { ImageJob } from "../../../db/image-job-store";
import { contractReader, contractRecovery } from "../contract";
import { reviewIdV4, type reviewSigner } from "../review-signature";
import { distinctFrameOutput, submittedFile } from "./frame-input";
import { needsMediaProof, signedMediaGuard } from "./media-input";
import { isPoyoInputV2, matchesInputCount, poyoInputSeconds } from "./poyo-input-v2";
import { wanDelivery } from "./wan-input";

export { isPoyoInputV2, poyoInputSeconds, poyoWireMatches } from "./poyo-input-v2";

type Sign = Awaited<ReturnType<typeof reviewSigner>>;
type Identity = Pick<ImageJob, "provider" | "model" | "operation">;
type Job = Identity &
	Pick<ImageJob, "id" | "contract" | "binding" | "save_seconds"> &
	Partial<Pick<ImageJob, "business_id">>;
const route = "POST /api/generate/submit";
const clickPrefix = /^(poyo[12])\.([0-9a-f]{64})(?:\.|$)/;
const proof =
	/^(poyo[12])\.([0-9a-f]{64})\.([0-9a-f]{64}(?:\.[0-9a-f]{64}){0,12})\.([0-9a-f]{64})$/;

type Key = Identity & { route: string };
export function isPoyoInput(key: Key) {
	return isPoyoInputV1(key) || isPoyoInputV2(key);
}

function isPoyoInputV1(key: Key) {
	return (
		key?.provider === "poyo" &&
		key.route === route &&
		((key.model === "pixverse-v7" && key.operation === "first-frame-to-video") ||
			((key.model === "pixverse-v7" || key.model === "muse-video-2") &&
				key.operation === "reference-to-video"))
	);
}

export function protectsPoyoInput(job: Identity & Pick<Job, "binding">) {
	return (
		job.binding?.startsWith("poyo1.") ||
		job.binding?.startsWith("poyo2.") ||
		isPoyoInput({ provider: job.provider, model: job.model, operation: job.operation, route })
	);
}

export function requiresSaveInputProof(job: Identity & Pick<Job, "binding">) {
	return protectsPoyoInput(job) || isExtMediaJob(job) || needsMediaProof(job);
}

// The contract fixes the roles and counts, while the binding can vary by batch member.
function profile(contract: string, count: number) {
	let stored: Record<string, unknown> & { operationKey: Identity & { route: string } };
	try {
		stored = JSON.parse(contract);
	} catch {
		return;
	}
	const key = stored?.operationKey;
	if (stored?.v === 1 && isPoyoInputV2(key))
		return matchesInputCount(key, stored, count) ? key : undefined;
	if (
		stored?.v !== 1 ||
		!isPoyoInputV1(key) ||
		stored.referenceVideo !== undefined ||
		stored.referenceVideos !== undefined ||
		stored.referenceAudio !== undefined ||
		stored.subjectViews !== undefined
	)
		return;
	if (key.operation === "first-frame-to-video") {
		if (
			count !== 1 ||
			stored.references !== undefined ||
			!Array.isArray(stored.frames) ||
			stored.frames.length !== 1 ||
			stored.frames[0] !== "start"
		)
			return;
	} else if (stored.frames !== undefined || count < 1 || count > 10 || stored.references !== count)
		return;
	return key;
}

function tag(sign: Sign, id: string, url: URL) {
	return sign("poyo-video-address-v1", id, wanMediaAddress(url));
}

function seal(
	sign: Sign,
	id: string,
	contract: string,
	accepted: string,
	tags: string[],
	seconds: number | undefined,
) {
	if (seconds !== undefined)
		return sign("poyo-video-input-v2", id, contract, accepted, seconds, tags);
	return sign("poyo-video-input-v1", id, contract, accepted, tags);
}

export function poyoBinding(
	sign: Sign,
	id: string,
	contract: string,
	accepted: string,
	urls: readonly string[],
) {
	const key = profile(contract, urls.length);
	if (!/^[0-9a-f]{64}$/.test(accepted) || !key) throw new Error("Missing video input evidence.");
	const tags = urls.map((value) => tag(sign, id, new URL(value)));
	const seconds = poyoInputSeconds(key);
	return [
		seconds === undefined ? "poyo1" : "poyo2",
		accepted,
		...tags,
		seal(sign, id, contract, accepted, tags, seconds),
	].join(".");
}

// Only for matching an already signed click. Media always requires the complete proof.
export function poyoAccepted(binding: string, job: Identity, key: Key) {
	if (
		!isPoyoInput(key) ||
		key.model !== job.model ||
		key.operation !== job.operation ||
		key.provider !== job.provider
	)
		return;
	// The click authenticates its own key and accepted terms. Never require an
	// intact delivery contract to retrieve the ID of an already claimed job.
	if (/^[0-9a-f]{64}$/.test(binding)) return binding;
	const match = clickPrefix.exec(binding);
	if (match?.[1] === (isPoyoInputV2(key) ? "poyo2" : "poyo1")) return match[2];
}

// A malformed contract normally marks a possible original-media trial. A
// recognized ordinary video click still allows replay and a status-only read.
// This check never authorizes delivery.
export function hasPoyoVideoClick(job: Identity & Pick<Job, "id" | "binding">) {
	return (
		!!job.binding &&
		reviewIdV4.test(job.id) &&
		job.binding.includes(".") &&
		!!poyoAccepted(job.binding, job, { ...job, route })
	);
}

function distinctPoyoOutput(job: Job, sign: Sign | undefined) {
	const { id, binding, contract } = job;
	const match = binding && proof.exec(binding);
	if (!match || !sign || !contract) return;
	const [, version, accepted, addresses, signature] = match;
	const tags = addresses.split(".");

	const key = profile(contract, tags.length);
	if (!key) return;
	const seconds = poyoInputSeconds(key);
	if (
		version !== (seconds === undefined ? "poyo1" : "poyo2") ||
		signature !== seal(sign, id, contract, accepted, tags, seconds) ||
		key.provider !== job.provider ||
		key.model !== job.model ||
		key.operation !== job.operation ||
		job.save_seconds !== (seconds ?? (key.model === "muse-video-2" ? 30 : 60))
	)
		return;
	return (value: unknown) => {
		const url = typeof value === "string" && URL.parse(value);
		return !!url && !tags.includes(tag(sign, id, url));
	};
}

/** An absent guard means ordinary delivery. A guard without a predicate withholds media. */
export function videoInputGuard(
	job: Job,
	sign: Sign | undefined,
):
	| {
			distinctOutput: ((value: unknown) => boolean) | undefined;
			/** Names a returned clip or sound, on the operation that explains one. */
			submittedFile?: (value: unknown) => boolean;
	  }
	| undefined {
	// Only its own operations can seal this binding. On any other job it withholds everything.
	if (needsMediaProof(job)) return signedMediaGuard(job, sign);
	if (isExtMediaJob(job)) {
		const input =
			sign && contractReader(job.contract, "video", job.provider, job) === "current"
				? contractRecovery(job.contract)?.frameInput
				: undefined;
		return {
			distinctOutput:
				input && distinctFrameOutput(sign, job.id, input.key, input.proof, input.references, input),
			...(input &&
				isExtMixed(input.key) && {
					submittedFile: submittedFile(sign, job.id, input.key, input.proof, undefined, input),
				}),
		};
	}
	return protectsPoyoInput(job)
		? { distinctOutput: distinctPoyoOutput(job, sign) }
		: wanDelivery(job, sign);
}
