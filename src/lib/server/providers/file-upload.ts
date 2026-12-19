import { parseReferenceUrl } from "../../shared/image-studio/references";
import type { StagedMediaDescriptor } from "../../shared/media-staging/descriptor";
import type { Rejection } from "./image-job";

export type UploadFile = Pick<StagedMediaDescriptor, "mime" | "size">;
/** The rows of SPEC-upload-activity §5's retry table. */
export type UploadRow = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;
/** A Siluet reason code for an attempt that ended without a receipt (SPEC-diagnostics). */
export type UploadReason =
	| "dns"
	| "connect"
	| "stall"
	| "receipt"
	| "ceiling"
	| "reset"
	| "acknowledgement"
	| "timeout"
	| "throttled"
	| "http-5xx"
	| "cloudflare"
	| "body-read"
	| "contradictory"
	| "policy"
	| "status"
	| "shutdown";
export type HoldEvidence = {
	readonly status: number | null;
	readonly reason: UploadReason | undefined;
	readonly headers: Headers;
};

/** Provider terms for one transfer. Retry accounting and shared bounds stay in the service. */
export type UploadPolicy = {
	readonly stallMs: number;
	readonly receiptBaseMs: number;
	readonly reuseWithoutExpiry: boolean;
	readonly holdUntil: (evidence: HoldEvidence, now: number) => number | undefined;
	/** Include the receipt's URL in redaction even if the response fails validation. */
	readonly receiptUrl: (body: unknown) => unknown;
};

export type UploadOutcome =
	/**
	 * No receipt. `retry` is set only for rows the table retries; an unknown without it ends the
	 * file. `sent: false` only when the transport proved no request byte left.
	 */
	| { kind: "unknown"; row?: UploadRow; retry?: boolean; reason?: UploadReason; sent?: false }
	| { kind: "stage-changed"; sent?: false }
	| { kind: "stored"; reason?: "expired-link" }
	/** An invalid expiry permits at most first use. Only ToAPIs can reuse an absent expiry. */
	| { kind: "ready"; url: string; expiresAt?: number; invalidExpiry?: true }
	| { kind: "rejected"; reason: Rejection };
const stop = (row: UploadRow, reason: UploadReason) =>
	({ kind: "unknown", row, retry: false, reason }) as const;
const retry = (row: UploadRow, reason: UploadReason) =>
	({ kind: "unknown", row, retry: true, reason }) as const;
/** Row 1: a policy violation, a contradictory receipt, or anything outside an envelope. */
export const contradictory = stop(1, "contradictory");
/** Row 5: a 2xx response with no readable JSON object. */
export const lostAcknowledgement = retry(5, "acknowledgement");
/** Row 12: an unknown 404 or any other code inside the provider's envelope. */
export const unknownStatus = stop(12, "status");
/** Row 9: a Poyo.ai HTTP 402 without its business-code envelope. */
export const unprovenPayment = stop(9, "status");
export const bodyReadFailed = retry(6, "body-read");

// Row 7: HTTP 408, 429, 500, 502, 503 and 504, and the same business codes.
const transientCodes = new Map<unknown, UploadReason>([
	[408, "timeout"],
	[429, "throttled"],
	[500, "http-5xx"],
	[502, "http-5xx"],
	[503, "http-5xx"],
	[504, "http-5xx"],
]);
export function transientUpload(code: unknown) {
	const reason = transientCodes.get(code);
	return reason ? retry(7, reason) : undefined;
}
export const throttledUpload = retry(7, "throttled");
/** Row 8: Poyo.ai's Cloudflare front answered 520–524. */
export const cloudflareUpload = retry(8, "cloudflare");
export const isSuccess = (status: number) => status >= 200 && status < 300;
/** An error status whose body holds any of these is row 1. */
export function holdsReceipt(body: Record<string, unknown>, keys: readonly string[]) {
	return body.data != null || keys.some((key) => body[key] != null);
}
function expiry(value: unknown, suffixlessUtc: boolean) {
	if (typeof value !== "string") return undefined;
	const match =
		/^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.(\d+))?(Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?$/i.exec(
			value,
		);
	if (!match) return undefined;
	const [, date, fraction = "", zone] = match;
	if (!zone && !suffixlessUtc) return undefined;
	const day = Date.parse(`${date}T00:00:00Z`);
	const time = Date.parse(zone ? value : `${value}Z`);
	if (
		!Number.isFinite(day) ||
		!new Date(day).toISOString().startsWith(`${date}T`) ||
		!Number.isFinite(time)
	)
		return undefined;
	// Date.parse truncates sub-millisecond digits, so round up and never refuse before true expiry.
	return /[1-9]/.test(fraction.slice(3)) ? time + 1 : time;
}
/** Check again at draft handoff, including for a reused receipt. */
export function usableUploadUrl(url: unknown, mime: UploadFile["mime"]): url is string {
	if (
		typeof url !== "string" ||
		url.length > 8192 ||
		!url.isWellFormed() ||
		url !== url.trim() ||
		!/^https:\/\//i.test(url) ||
		!parseReferenceUrl(url) ||
		new URL(url).port
	)
		return false;
	// URL.port normalizes an explicit :443 away. Uploads 2 disallows even that port.
	if (mime === "video/mp4" || mime === "audio/wav")
		return Buffer.byteLength(url) <= 2048 && !/^https:\/\/[^/?#]*:\d*(?:[/?#]|$)/i.test(url);
	return true;
}

export function storedUpload(
	id: unknown,
	url: unknown,
	mime: unknown,
	size: unknown,
	expires: unknown,
	file: UploadFile,
	suffixlessZone?: "UTC",
): UploadOutcome {
	const expiresAt = expiry(expires, suffixlessZone === "UTC");
	if (typeof id !== "string" || !id.trim()) return contradictory;
	if (!usableUploadUrl(url, file.mime) || mime !== file.mime || size !== file.size)
		return { kind: "stored" };
	if (expiresAt !== undefined && expiresAt <= Date.now())
		return { kind: "stored", reason: "expired-link" };
	// An omitted JSON field reads as undefined. An explicit null is a supplied, invalid value.
	if (expiresAt !== undefined) return { kind: "ready", url, expiresAt };
	return { kind: "ready", url, ...(expires !== undefined && { invalidExpiry: true }) };
}
