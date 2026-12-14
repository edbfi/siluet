import type { ProviderId } from "../../../shared/providers/connections";
import type { HoldEvidence, UploadOutcome } from "../../providers/file-upload";
import { retryAfterMs } from "../../providers/retry-after";
import type { UploadFailure, UploadPostBounds } from "../../providers/upload-post";
import { fileProviders } from "./file-providers";

/** No file starts a new attempt this long after its first attempt started. */
export const fileCapMs = 90 * 60_000;
/** Proven-unsent failures keep retrying until this long after the file's first attempt. */
export const unsentRetryMs = 10 * 60_000;
/** A `Retry-After` past this stops the job; the hold still applies to the next one. */
export const throttleStopMs = 10 * 60_000;
const retryAfterCapMs = 60 * 60_000;

// The buffered tail still crosses the wire after the last pull: about 33 kB/s over at most 8 MiB.
const tailBytes = 8 * 1024 * 1024;
const floorBytesPerSecond = 33_000;

/** SPEC-upload-activity §5 "Timeouts", for one attempt at a file of `size` bytes. */
export function uploadBounds(provider: ProviderId, size: number): UploadPostBounds {
	const { stallMs, receiptBaseMs } = fileProviders[provider].uploadPolicy;
	const tail = Math.ceil((Math.min(size, tailBytes) / floorBytesPerSecond) * 1000);
	// 5 min + 1 min per 2,000,000 bytes, at most 60 min.
	const ceilingMs = Math.min(60 * 60_000, 5 * 60_000 + Math.ceil((size * 60_000) / 2_000_000));
	return {
		connectMs: 30_000,
		stallMs,
		receiptMs: receiptBaseMs + tail,
		ceilingMs,
		// Siluet's own bounds must fire before Bun's per-request socket idle timer.
		idleMs: ceilingMs + 60_000,
	};
}

/** Before retry n: min(60 s, 2 s × 2^(n−1)) × a uniform factor in [0.5, 1]. */
export function backoffMs(n: number, random: () => number) {
	const base = Math.min(60_000, 2000 * 2 ** (n - 1));
	return Math.round(base * (0.5 + Math.min(1, Math.max(0, random())) * 0.5));
}

/**
 * The longer of the provider's hold and Retry-After (capped at 1 hour).
 * Only a Retry-After over 10 minutes stops the job (SPEC-upload-activity §5).
 */
export function uploadHold(provider: ProviderId, evidence: HoldEvidence, now: number) {
	const retryAfter = retryAfterMs(evidence.headers.get("retry-after"), now);
	const holds: number[] = [];
	if (retryAfter !== null) holds.push(now + Math.min(retryAfter, retryAfterCapMs));
	const providerHold = fileProviders[provider].uploadPolicy.holdUntil(evidence, now);
	if (providerHold !== undefined) holds.push(providerHold);
	return {
		until: holds.length ? Math.max(...holds) : null,
		retryAfterMs: retryAfter,
		throttled: retryAfter !== null && retryAfter > throttleStopMs,
	};
}

/**
 * An attempt that ended without a complete response, by its row: DNS (2) and a proven-unsent
 * connect failure (3) are not sent; any other connect failure (3), a bound or a reset before the
 * whole body was produced (4), and a lost acknowledgement (5) are uncertain and retried; a policy
 * violation (1) and shutdown (12) stop.
 */
export function transportOutcome(
	failure: UploadFailure,
	unsent: boolean,
	produced: boolean,
): Extract<UploadOutcome, { kind: "unknown" }> {
	switch (failure) {
		case "dns":
			return { kind: "unknown", row: 2, retry: true, reason: "dns", sent: false };
		case "connect":
			return unsent
				? { kind: "unknown", row: 3, retry: true, reason: "connect", sent: false }
				: { kind: "unknown", row: 3, retry: true, reason: "connect" };
		case "stall":
		case "receipt":
		case "ceiling":
			return { kind: "unknown", row: 4, retry: true, reason: failure };
		case "reset":
			return produced
				? { kind: "unknown", row: 5, retry: true, reason: "acknowledgement" }
				: { kind: "unknown", row: 4, retry: true, reason: "reset" };
		case "shutdown":
			return unsent
				? { kind: "unknown", row: 12, retry: false, reason: "shutdown", sent: false }
				: { kind: "unknown", row: 12, retry: false, reason: "shutdown" };
		case "destination":
		case "policy":
			return { kind: "unknown", row: 1, retry: false, reason: "policy" };
	}
}
