import { isSharedOriginal } from "../review-signature";

export const sharedSinglePrefix = "original-shared-single-v2:";
export const trialPrefix = "original-shared-single-v1:";

export const sharedSingleBinding = (digest: string) => sharedSinglePrefix + digest;

export function matchesSharedBinding(binding: string, digest: string) {
	return binding === sharedSingleBinding(digest) || binding === trialPrefix + digest;
}

export function sharedVersion(binding: string | null | undefined) {
	if (typeof binding !== "string") return;
	const prefix = binding.startsWith(sharedSinglePrefix) ? sharedSinglePrefix : trialPrefix;
	if (!binding.startsWith(prefix) || !/^[0-9a-f]{64}$/.test(binding.slice(prefix.length))) return;
	return prefix === sharedSinglePrefix ? 2 : 1;
}

// Routing only. Match originalWorkEnabled in db/set-retry. Every privileged
// use still requires validSharedClaim and the installation's signing key.
export function sharedClosed(job: {
	id: string;
	binding?: string | null;
	contract: string | null;
}) {
	if (!isSharedOriginal(job.id)) return false;
	if (sharedVersion(job.binding) !== 2 || !job.contract) return true;
	try {
		const { delivery } = JSON.parse(job.contract);
		return (
			delivery?.issuer !== "shared-original" ||
			delivery.version !== 2 ||
			delivery.kind !== "single-video"
		);
	} catch {
		return true;
	}
}
