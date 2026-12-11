import type { buildDerivedFor } from "../../shared/image-studio/derived";
import type { buildSeedreamRequest } from "../../shared/image-studio/seedream";
import type { buildZImageRequest } from "../../shared/image-studio/z-image";
import type { CheckFetch } from "./connection-check";

export type ReviewedImageRequest = ReturnType<
	typeof buildSeedreamRequest | typeof buildZImageRequest | typeof buildDerivedFor
>;

export type Rejection =
	| "validation"
	| "permission"
	| "authorization"
	| "quota"
	| "filtering"
	| "media-input";

export type Submission =
	| { kind: "accepted"; taskId: string }
	| { kind: "rejected"; reason: Rejection }
	| { kind: "throttled"; retryAfter: string | null }
	| { kind: "unknown" };

export type TaskState = "waiting" | "running" | "completed" | "failed";
export type TaskFailureReason = "reference_media_unreadable";
/** `held-contract` is Siluet's own pause: a newer adapter version wrote the job's contract. */
export type StatusPause = "authorization" | "missing-task" | "unknown-status" | "held-contract";
export type TaskBilling = { totalTokens?: number } & (
	| { status: "reported"; credits: string }
	| { status: "settled" | "refunded"; credits: string | null; usd: string | null }
	| { status: "unknown" | "conflicting" | "pending" }
);

/**
 * One delivered position of an ordered set: its link (null when it fails the URL policy), a
 * provider-reported failure, or null for a position the provider skipped.
 */
export type SetEntry = { url: string | null } | { failed: true } | null;

export type TaskObservation = { retryAfter: string | null; queryAfter?: number } & (
	| {
			kind: "observed";
			state: TaskState;
			failureReason: TaskFailureReason | null;
			transientFailure?: "service_busy" | "request_rate_limited";
			settlementPending?: boolean;
			billing: TaskBilling | null;
			resultUrl: string | null;
			/** A set's delivered entries in position order; later positions were not delivered. */
			resultSet?: readonly SetEntry[];
			unsupportedImageSet?: true;
			unsupportedVideoResult?: true;
			/** A completed image task returned more than one image: held, never saved. */
			multipleImageResult?: true;
			expiresAt: number | null;
	  }
	| { kind: "paused"; reason: StatusPause }
	/** `limited`: the provider rate-limited this read (HTTP 429, or Poyo.ai's code 429). */
	| { kind: "temporary"; limited?: true }
);

export const statusTimeoutMs = 5_000;
const maxResponseBytes = 256 * 1024;

async function boundedJson(response: Response): Promise<unknown> {
	if (!response.body) return null;
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let size = 0;
	let json = "";
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) return JSON.parse(json + decoder.decode());
			size += value.byteLength;
			if (size > maxResponseBytes) {
				void reader.cancel().catch(() => {});
				return null;
			}
			json += decoder.decode(value, { stream: true });
		}
	} finally {
		reader.releaseLock();
	}
}

export async function requestImageJson(
	read: CheckFetch,
	url: string,
	key: string,
	request?: { method: string; body: unknown },
) {
	try {
		const headers = new Headers({ Authorization: `Bearer ${key}`, Accept: "application/json" });
		if (request) headers.set("Content-Type", "application/json");
		const response = await read(url, {
			method: request?.method ?? "GET",
			headers,
			...(request && { keepalive: false, body: JSON.stringify(request.body) }),
			redirect: "error",
			signal: AbortSignal.timeout(request ? 30_000 : statusTimeoutMs),
		});
		return {
			ok: response.ok,
			status: response.status,
			category: response.headers.get("X-RateLimit-Category"),
			remaining: response.headers.get("X-RateLimit-Remaining"),
			reset: response.headers.get("X-RateLimit-Reset"),
			retryAfter: response.headers.get("Retry-After"),
			body: await boundedJson(response).catch((): null => null),
		};
	} catch {
		return {
			ok: false,
			status: 0,
			category: null,
			remaining: null,
			reset: null,
			retryAfter: null,
			body: null,
		};
	}
}

export function isTaskId(value: unknown): value is string {
	return typeof value === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(value);
}

export function decimalText(value: unknown): string | null {
	return typeof value === "string" && /^(0|[1-9]\d{0,127})(\.\d{1,128})?$/.test(value)
		? value
		: null;
}

export function imageResultUrl(value: unknown): string | null {
	if (typeof value !== "string" || value.length > 8_192) return null;
	try {
		const url = new URL(value);
		return url.protocol === "https:" && !url.username && !url.password ? value : null;
	} catch {
		return null;
	}
}
