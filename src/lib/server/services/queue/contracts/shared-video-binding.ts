import { isSharedOriginal } from "../review-signature";
import { contractMarker, hasPairOutcome } from "./contract-marker";
import { seedanceStamp } from "./seedance-generation-v6";

// Only a qualified offline archive can supply this constant. No active build yet.
export const activeSeedanceStamp: string | null = null;

export function checkBuildStamp(stamp: string | null) {
	if (stamp !== null && !seedanceStamp(stamp)) throw new Error("Invalid Seedance build stamp.");
}

// The v6 envelope has only named fields and small unsigned integers. Reject
// numeric keys and spellings the JS parser can reorder, round or normalize.
export const invalidTrialNumber = /"[0-9]+":|([:,]|\[)(-|[0-9]{16}|[0-9]+[.eE])/;

export const currentSharedVersion = 8;
const versions = [currentSharedVersion, 7, 6, 5, 4, 3, 2, 1] as const;
export type SharedVersion = (typeof versions)[number];

export function offlineSharedVersion(version: SharedVersion | undefined) {
	return version === 1 || version === 6;
}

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
type RoutingJob = {
	id: string;
	binding?: string | null;
	contract: string | null;
	save_outcome?: string | null;
};

export function sharedRouting(stamp: string | null) {
	checkBuildStamp(stamp);
	function sharedClosed(job: RoutingJob) {
		if (hasPairOutcome(job.save_outcome)) return true;
		if (job.contract && pairMarker.test(job.contract)) return true;
		if (!isSharedOriginal(job.id))
			return (
				!!job.binding?.startsWith(sharedBindingPrefix) ||
				(!!job.contract &&
					(sharedIssuerMarker.test(job.contract) || sharedSingleMarker.test(job.contract)))
			);
		const version = sharedVersion(job.binding);
		if (!version || version === 1 || (version === 6 && !stamp) || !job.contract) return true;
		try {
			const parsed = JSON.parse(job.contract);
			const { delivery, candidateStamp } = parsed;
			if (version === 6) {
				// The sealed contract contains no creator text. Require one compact root
				// stamp and reject duplicate fields. SQLite takes the first and JS the last.
				const key = '"candidateStamp"';
				if (
					candidateStamp !== stamp ||
					JSON.stringify(parsed) !== job.contract ||
					invalidTrialNumber.test(job.contract) ||
					job.contract.includes("\\") ||
					!job.contract.includes(`${key}:"${stamp}"`) ||
					job.contract.indexOf(key) !== job.contract.lastIndexOf(key)
				)
					return true;
			}
			return (
				delivery?.issuer !== "shared-original" ||
				delivery.version !== version ||
				delivery.kind !== "single-video"
			);
		} catch {
			return true;
		}
	}

	function pausedSharedVersion(job: RoutingJob) {
		return offlineSharedVersion(sharedVersion(job.binding)) && sharedClosed(job);
	}
	return { sharedClosed, pausedSharedVersion };
}
export const { sharedClosed, pausedSharedVersion } = sharedRouting(activeSeedanceStamp);
