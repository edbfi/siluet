import { isSharedOriginal } from "../review-signature";
import { contractMarker, pairRemovalMarker, pairRemovedMarker } from "./contract-marker";

export const currentSharedVersion = 5;
const versions = [currentSharedVersion, 4, 3, 2, 1] as const;
export type SharedVersion = (typeof versions)[number];

export const sharedSinglePrefix = (version: SharedVersion) => `original-shared-single-v${version}:`;
export const sharedSingleBinding = (digest: string) =>
	sharedSinglePrefix(currentSharedVersion) + digest;

export function matchesSharedBinding(binding: string, digest: string) {
	return versions.some((version) => binding === sharedSinglePrefix(version) + digest);
}

export function sharedVersion(binding: string | null | undefined) {
	if (typeof binding !== "string") return;
	for (const version of versions) {
		const prefix = sharedSinglePrefix(version);
		if (binding.startsWith(prefix) && /^[0-9a-f]{64}$/.test(binding.slice(prefix.length)))
			return version;
	}
}

export const sharedBindingPrefix = "original-shared-";
export const pairBindingPrefix = "original-shared-pair-";
export const pairMarker = contractMarker("kind", "video-and-last-frame");
export const sharedIssuerMarker = contractMarker("issuer", "shared-original");
export const sharedSingleMarker = contractMarker("kind", "single-video");

// Routing only. Match originalWorkEnabled in db/set-retry. Every privileged
// use still requires validSharedClaim and the installation's signing key.
export function sharedClosed(job: {
	id: string;
	binding?: string | null;
	contract: string | null;
	save_outcome?: string | null;
}) {
	if (
		job.save_outcome &&
		(pairRemovalMarker.test(job.save_outcome) || pairRemovedMarker.test(job.save_outcome))
	)
		return true;
	if (job.contract && pairMarker.test(job.contract)) return true;
	if (!isSharedOriginal(job.id))
		return (
			!!job.binding?.startsWith(sharedBindingPrefix) ||
			(!!job.contract &&
				(sharedIssuerMarker.test(job.contract) || sharedSingleMarker.test(job.contract)))
		);
	const version = sharedVersion(job.binding);
	if (!version || version === 1 || !job.contract) return true;
	try {
		const { delivery } = JSON.parse(job.contract);
		return (
			delivery?.issuer !== "shared-original" ||
			delivery.version !== version ||
			delivery.kind !== "single-video"
		);
	} catch {
		return true;
	}
}
