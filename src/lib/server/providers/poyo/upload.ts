import { isRecord } from "../connection-check";
import {
	cloudflareUpload,
	contradictory,
	holdsReceipt,
	isSuccess,
	lostAcknowledgement,
	storedUpload,
	transientUpload,
	type UploadFile,
	type UploadOutcome,
	type UploadPolicy,
	unknownStatus,
	unprovenPayment,
} from "../file-upload";

const receiptKeys = ["file_id", "file_url"] as const;

export const poyoUploadPolicy: UploadPolicy = {
	stallMs: 90_000,
	receiptBaseMs: 120_000,
	reuseWithoutExpiry: false,
	holdUntil: ({ status, reason }, now) =>
		status === 429 || reason === "throttled" ? now + 60_000 : undefined,
	receiptUrl: (body) => (isRecord(body) && isRecord(body.data) ? body.data.file_url : undefined),
};

/**
 * One upload response, routed to its row of SPEC-upload-activity §5's retry table.
 * `body` is the parsed JSON, or `undefined` when the body was not JSON.
 * https://docs.poyo.ai/api-manual/file-series/upload-stream
 * https://docs.poyo.ai/api-manual/error-codes
 */
export function interpretPoyoUpload(
	status: number,
	body: unknown,
	file: UploadFile,
): UploadOutcome {
	const object = isRecord(body) ? body : null;
	const ok = isSuccess(status);
	// Row 1: an error status whose body holds data, a file ID or a URL.
	if (!ok && object && holdsReceipt(object, receiptKeys)) return contradictory;
	// Rows 7 and 8 by HTTP status, whatever the body: Cloudflare pages, detail-only 429 and 500.
	const transient = transientUpload(status);
	if (transient) return transient;
	if (status >= 520 && status <= 524) return cloudflareUpload;
	if (ok && !object) return lostAcknowledgement;
	if (object?.success === true) {
		if (!ok || object.code !== 200 || object.error != null || object.detail != null)
			return contradictory;
		const data = object.data;
		if (!isRecord(data)) return contradictory;
		return storedUpload(
			data.file_id,
			data.file_url,
			data.mime_type,
			data.file_size,
			data.expires_at,
			file,
			// The stream receipt documents suffixless expires_at as UTC (2026-12-06).
			"UTC",
		);
	}
	const code = object ? envelopeCode(status, object) : undefined;
	if (code === undefined) return status === 402 ? unprovenPayment : contradictory;
	const business = transientUpload(code);
	if (business) return business;
	if (code === 400 || code === 413 || code === 422)
		return { kind: "rejected", reason: "validation" };
	if (code === 401 || code === 403) return { kind: "rejected", reason: "authorization" };
	if (code === 402) return { kind: "rejected", reason: "quota" };
	return unknownStatus;
}

/**
 * The code inside Poyo.ai's error envelope, which never holds data, a file ID or a URL:
 * `success: false` with a numeric `code` equal to the HTTP status, or any code on a 2xx; or,
 * with no `code`, FastAPI's `detail` on HTTP 400, 401, 403, 413 or 422, whose code is the status.
 */
function envelopeCode(status: number, body: Record<string, unknown>) {
	if (holdsReceipt(body, receiptKeys)) return undefined;
	const { code, success, detail } = body;
	if (success === false && typeof code === "number" && (code === status || isSuccess(status)))
		return code;
	if (code != null || (success !== undefined && success !== false)) return undefined;
	const documented =
		typeof detail === "string"
			? detail.trim().length > 0
			: Array.isArray(detail) &&
				detail.length > 0 &&
				detail.every(
					(entry) => isRecord(entry) && typeof entry.msg === "string" && Array.isArray(entry.loc),
				);
	return documented && [400, 401, 403, 413, 422].includes(status) ? status : undefined;
}
