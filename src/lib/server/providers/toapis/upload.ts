import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import { isRecord } from "../connection-check";
import {
	bodyReadFailed,
	contradictory,
	holdsReceipt,
	isSuccess,
	lostAcknowledgement,
	storedUpload,
	throttledUpload,
	transientUpload,
	type UploadFile,
	type UploadOutcome,
	type UploadPolicy,
	unknownStatus,
} from "../file-upload";
import { uploadLimit, uploadThrottled } from "./rate-limits";

export const toapisAudioUploadUrl = `${toapisOrigin}/v1/uploads/audios`;
export const toapisVideoUploadUrl = `${toapisOrigin}/v1/uploads/videos`;

const receiptKeys = ["id", "url"] as const;
export const toapisUploadPolicy: UploadPolicy = {
	stallMs: 120_000,
	receiptBaseMs: 300_000,
	// ToAPIs allows repeated use and gives no minimum lifetime.
	reuseWithoutExpiry: true,
	holdUntil: ({ headers }, now) =>
		uploadLimit(headers.get("x-ratelimit-remaining"), headers.get("x-ratelimit-reset"), now),
	receiptUrl: (body) => (isRecord(body) && isRecord(body.data) ? body.data.url : undefined),
};

const validation = [
	"invalid_image",
	"invalid_image_file",
	"invalid_parameter_error",
	"invalid_value",
];
const quota = ["insufficient_user_quota", "quota_not_enough", "token_quota_not_enough"];

/**
 * One upload response, routed to its row of SPEC-upload-activity §5's retry table.
 * `body` is the parsed JSON, or `undefined` when the body was not JSON.
 * https://docs.toapis.com/docs/en/api-reference/uploads/images
 * https://docs.toapis.com/docs/en/api-reference/uploads/videos.md (979b4fdb7814)
 * The video route takes one multipart file up to 50 MB. Its success envelope
 * uses the same id, url, mime_type and size fields, with no promised expiry.
 * https://docs.toapis.com/docs/en/api-reference/errors
 */
export function interpretToapisUpload(
	status: number,
	body: unknown,
	file: UploadFile,
): UploadOutcome {
	const object = isRecord(body) ? body : null;
	const ok = isSuccess(status);
	// Row 1: an error status whose body holds data, a file ID or a URL.
	if (!ok && object && holdsReceipt(object, receiptKeys)) return contradictory;
	const transient = transientUpload(status);
	if (transient) return transient;
	if (ok && !object) return lostAcknowledgement;
	if (!object) return contradictory;
	const { data, success } = object;
	if (success === true) {
		if (
			!ok ||
			object.error != null ||
			(object.code != null && object.code !== 200) ||
			!isRecord(data)
		)
			return contradictory;
		return storedUpload(data.id, data.url, data.mime_type, data.size, data.expires_at, file);
	}
	// The envelope: `success` absent or false, and no data, file ID or URL. The nested `error`
	// without `success` is how the rate-limit codes arrive.
	if ((success !== undefined && success !== false) || holdsReceipt(object, receiptKeys))
		return contradictory;
	const error = isRecord(object.error) ? object.error : null;
	// An absent code falls through; a present one is a name or a number, and anything else,
	// `null` included, is row 1.
	const codes = [error && "code" in error ? error.code : undefined, object.code];
	if (codes.some((value) => value !== undefined && !isCode(value))) return contradictory;
	const code =
		error?.code ?? object.code ?? (typeof object.error === "string" ? object.error : undefined);
	// Row 6, checked before row 10.
	if (status === 400 && [code, error?.type, object.message].includes("read_request_body_failed"))
		return bodyReadFailed;
	if (uploadThrottled(object)) return throttledUpload;
	if (status >= 400 && validation.includes(String(code)))
		return { kind: "rejected", reason: "validation" };
	if (status >= 400 && quota.includes(String(code))) return { kind: "rejected", reason: "quota" };
	if (
		(status === 401 || status === 403) &&
		(!code || code === status || code === "authentication_error" || code === "access_denied")
	)
		return { kind: "rejected", reason: "authorization" };
	if ([400, 413, 422].includes(status) && success === false && !code)
		return { kind: "rejected", reason: "validation" };
	return unknownStatus;
}

const isCode = (value: unknown): value is string | number =>
	typeof value === "string" || typeof value === "number";
