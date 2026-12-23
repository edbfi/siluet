import {
	isExtMediaJob,
	isExtMixed,
	isExtMixedJob,
} from "#lib/shared/media-catalog/seedance-ext.ts";
import { wanMediaAddress } from "../../../../shared/media-catalog/toapis-wan26";
import type { ImageJob } from "../../../db/image-job-store";
import { contractReader, contractRecovery } from "../contract";
import { reviewIdV4, type reviewSigner } from "../review-signature";
import { distinctFrameOutput, submittedFile } from "./frame-input";
import { issuedSubjectCounts } from "./issued-references";
import { mediaFile } from "./media-file";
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
	/^(poyo[12])\.([0-9a-f]{64})\.([0-9a-f]{64}(?:\.[0-9a-f]{64}){0,13})\.([0-9a-f]{64})$/;

type Key = Identity & { route: string };
type Profile = { key: Key; clips: readonly number[] };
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

/** Where a pair's subject clips stand among its links: the frames come first, then each subject. */
function clipPositions(key: Key, namedSubjects: unknown) {
	let next = 2;
	return (issuedSubjectCounts(key, namedSubjects) ?? []).flatMap(([, links]) => {
		const at = next;
		next += links;
		return links === 1 ? [at] : [];
	});
}

// The contract fixes the roles and counts, while the binding can vary by batch member.
function profile(contract: string, count: number): Profile | undefined {
	let stored: Record<string, unknown> & { operationKey: Identity & { route: string } };
	try {
		stored = JSON.parse(contract);
	} catch {
		return;
	}
	const key = stored?.operationKey;
	if (stored?.v === 1 && isPoyoInputV2(key))
		return matchesInputCount(key, stored, count)
			? { key, clips: clipPositions(key, stored.namedSubjects) }
			: undefined;
	if (
		stored?.v !== 1 ||
		!isPoyoInputV1(key) ||
		stored.referenceVideo !== undefined ||
		stored.referenceVideos !== undefined ||
		stored.referenceAudio !== undefined ||
		stored.subjectViews !== undefined ||
		stored.namedSubjects !== undefined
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
	return { key, clips: [] };
}

function tag(sign: Sign, id: string, url: URL) {
	return sign("poyo-video-address-v1", id, wanMediaAddress(url));
}
// A submitted clip can pass the MP4 check, so a returned one is matched by its file.
const fileTag = (sign: Sign, id: string, url: URL) =>
	sign("poyo-video-file-v1", id, mediaFile(url));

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
	const input = profile(contract, urls.length);
	if (!/^[0-9a-f]{64}$/.test(accepted) || !input) throw new Error("Missing video input evidence.");
	const { key, clips } = input;
	const tags = urls.map((value, i) =>
		(clips.includes(i) ? fileTag : tag)(sign, id, new URL(value)),
	);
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

function poyoGuard(job: Job, sign: Sign | undefined) {
	const { id, binding, contract } = job;
	const match = binding && proof.exec(binding);
	if (!match || !sign || !contract) return;
	const [, version, accepted, addresses, signature] = match;
	const tags = addresses.split(".");

	const input = profile(contract, tags.length);
	if (!input) return;
	const { key, clips } = input;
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
	const files = clips.map((i) => tags[i]);
	const submittedFile = (value: unknown) => {
		const url = typeof value === "string" && URL.parse(value);
		return !!url && files.includes(fileTag(sign, id, url));
	};
	return {
		distinctOutput(value: unknown) {
			const url = typeof value === "string" && URL.parse(value);
			return !!url && !tags.includes(tag(sign, id, url)) && !submittedFile(value);
		},
		...(files.length && { submittedFile }),
	};
}

/** Whether a pair sent a subject clip, so its results are compared by file (`comparesFiles`). */
export function sendsSubjectClip(job: Identity & Pick<Job, "contract">) {
	if (!job.contract?.includes('"namedSubjects"')) return false;
	try {
		return !!clipPositions({ ...job, route }, JSON.parse(job.contract).namedSubjects).length;
	} catch {
		return false;
	}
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
		? (poyoGuard(job, sign) ?? { distinctOutput: undefined })
		: wanDelivery(job, sign);
}
