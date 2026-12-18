import { wanMediaAddress } from "../../../../shared/media-catalog/toapis-wan26";
import type { ImageJob } from "../../../db/image-job-store";
import type { reviewSigner } from "../review-signature";
import { wanDelivery } from "./wan-input";

type Sign = Awaited<ReturnType<typeof reviewSigner>>;
type Identity = Pick<ImageJob, "provider" | "model" | "operation">;
type Job = Identity & Pick<ImageJob, "id" | "contract" | "binding" | "save_seconds">;
const route = "POST /api/generate/submit";
const proof = /^poyo1\.([0-9a-f]{64})\.([0-9a-f]{64}(?:\.[0-9a-f]{64}){0,9})\.([0-9a-f]{64})$/;

export function isPoyoInput(key: Identity & { route: string }) {
	return (
		key?.provider === "poyo" &&
		key.route === route &&
		((key.model === "pixverse-v7" && key.operation === "first-frame-to-video") ||
			((key.model === "pixverse-v7" || key.model === "muse-video-2") &&
				key.operation === "reference-to-video"))
	);
}

export function protectsPoyoInput(job: Identity & Pick<Job, "binding">) {
	return job.binding?.startsWith("poyo1.") || isPoyoInput({ ...job, route });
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
	if (
		stored?.v !== 1 ||
		!isPoyoInput(key) ||
		stored.referenceVideo !== undefined ||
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

function seal(sign: Sign, id: string, contract: string, accepted: string, tags: string[]) {
	return sign("poyo-video-input-v1", id, contract, accepted, tags);
}

export function poyoBinding(
	sign: Sign,
	id: string,
	contract: string,
	accepted: string,
	urls: readonly string[],
) {
	if (!/^[0-9a-f]{64}$/.test(accepted) || !profile(contract, urls.length))
		throw new Error("Missing video input evidence.");
	const tags = urls.map((value) => tag(sign, id, new URL(value)));
	return ["poyo1", accepted, ...tags, seal(sign, id, contract, accepted, tags)].join(".");
}

// Only for matching an already signed click. Media always requires the complete proof.
export function poyoAccepted(binding: string) {
	return proof.exec(binding)?.[1];
}

function distinctPoyoOutput(job: Job, sign: Sign | undefined) {
	const { id, binding, contract } = job;
	const match = binding && proof.exec(binding);
	if (!match || !sign || !contract) return;
	const [, accepted, addresses, signature] = match;
	const tags = addresses.split(".");
	if (signature !== seal(sign, id, contract, accepted, tags)) return;
	const key = profile(contract, tags.length);
	if (
		!key ||
		key.provider !== job.provider ||
		key.model !== job.model ||
		key.operation !== job.operation ||
		job.save_seconds !== (key.model === "muse-video-2" ? 30 : 60)
	)
		return;
	return (value: unknown) => {
		const url = typeof value === "string" && URL.parse(value);
		return !!url && !tags.includes(tag(sign, id, url));
	};
}

/** An absent guard means ordinary delivery. A guard without a predicate withholds media. */
export function videoInputGuard(job: Job, sign: Sign | undefined) {
	return protectsPoyoInput(job)
		? { distinctOutput: distinctPoyoOutput(job, sign) }
		: wanDelivery(job, sign);
}
