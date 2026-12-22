import type { LayerBox, LayerText } from "../../shared/gallery/positioned-layers";
import type { ImageTemplate } from "../../shared/image-studio/derived-request";
import type { buildSeedreamRequest } from "../../shared/image-studio/seedream";
import type { buildZImageRequest } from "../../shared/image-studio/z-image";
import type { CheckFetch } from "./connection-check";

export type ReviewedImageRequest =
	ImageTemplate | ReturnType<typeof buildSeedreamRequest | typeof buildZImageRequest>;

export type Rejection =
	"validation" | "permission" | "authorization" | "quota" | "filtering" | "media-input";

export type Submission =
	| { kind: "accepted"; taskId: string }
	| { kind: "rejected"; reason: Rejection }
	| { kind: "throttled"; retryAfter: string | null }
	| { kind: "unknown"; reason?: "private-task-id" };

export type TaskState = "waiting" | "running" | "completed" | "failed";
export type TaskFailureReason = "reference_media_unreadable";
/** `held-contract` is Siluet's own pause: a newer adapter version wrote the job's contract. */
export type StatusPause =
	"authorization" | "missing-task" | "unknown-status" | "held-contract" | "status-size";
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

/** An in-memory status result: a link and bounded private metadata for each positioned member. */
export type PositionedEntry = {
	index: number;
	url: string;
	box: LayerBox | null;
	width: unknown;
	height: unknown;
	format: unknown;
	contentType: unknown;
	size: unknown;
} & LayerText;

export type TaskObservation = {
	retryAfter: string | null;
	queryAfter?: number;
	/** The provider rate-limited this read (HTTP 429, or Poyo.ai's code 429). */
	limited?: true;
} & (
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
			unsupportedImageResult?: true;
			positionedLayers?: readonly PositionedEntry[];
			unsupportedLayers?: true;
			unsupportedVideoResult?: true;
			/** The returned link is a clip or sound this job submitted. */
			returnedInput?: true;
			/** Its backup link is one, while the primary is another file. */
			returnedBackup?: true;
			/** A completed image task returned more than one image: held, never saved. */
			multipleImageResult?: true;
			expiresAt: number | null;
	  }
	| { kind: "paused"; reason: StatusPause }
	| { kind: "temporary" }
);

export const submitTimeoutMs = 30_000;
export const statusTimeoutMs = 5_000;
export const maxImageResponseBytes = 256 * 1024;
const oversizedBody = Symbol("oversized response");

type TopLevelCheck = { names: readonly string[]; numberTokens: string[] };
type MemberCheck = boolean | TopLevelCheck;

// JSON.parse keeps the last value of a repeated member. Check operations that reject
// duplicates before tracking or Save. Never retain links from ambiguous fields.
// Scan only valid, byte-bounded JSON. Decode escaped names in their own object scope.
// For each root field, keep the array path if all its duplicates share one array. A caller
// discarding that entire array can still use the unambiguous envelope.
// On submit check the envelope and its error, keeping numeric tokens only for top-level IDs.
type Duplicate = Map<string, string[] | undefined>;
function repeatedMember(json: string, topLevel?: TopLevelCheck): Duplicate | null {
	const objects: { keys: Set<string>; name: string }[] = [];
	let arrays = 0,
		outerDepth = 0;
	let duplicate: Duplicate | null = null;
	let arrayPath: string[] | undefined;
	for (const match of json.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}[\]]/g)) {
		const [token] = match;
		if (token === "{") objects.push({ keys: new Set(), name: "" });
		else if (token === "}") objects.pop();
		else if (token === "[") {
			if (arrays++ === 0) outerDepth = objects.length;
		} else if (token === "]") {
			if (--arrays === 0) arrayPath = undefined;
		} else if (token.endsWith(":")) {
			const root = !arrays && objects.length === 1;
			if (topLevel && !root && objects[0]?.name !== "error") continue;
			const scope = objects.at(-1);
			if (!scope) throw new Error("Missing JSON object.");
			const name: string = JSON.parse(token.slice(0, -1));
			const identifier = topLevel && root && topLevel.names.includes(name);
			scope.name = name;
			if (scope.keys.has(name)) {
				// Keep scanning after unrelated duplicates. A later one can affect
				// task identity even when the first occurs in an unused subtree.
				duplicate ??= new Map();
				const field = objects[0].name;
				if (arrays) arrayPath ??= objects.slice(0, outerDepth).map((object) => object.name);
				// Compare array identity, so two sibling arrays never count as one.
				if (!duplicate.has(field)) duplicate.set(field, arrayPath);
				else if (duplicate.get(field) !== arrayPath) duplicate.set(field, undefined);
				if (identifier) return duplicate;
			}
			scope.keys.add(name);
			if (identifier) {
				// JSON.parse validated the document, but may have rounded a numeric identifier.
				const value = json.slice(match.index + token.length);
				const number = /^\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(value);
				if (number) topLevel.numberTokens.push(number[1]);
			}
		}
	}
	return duplicate;
}

async function boundedJson(response: Response, maxBytes: number, checkMembers: MemberCheck) {
	if (!response.body) return null;
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let size = 0;
	let json = "";
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) {
				if (!size) return null;
				json += decoder.decode();
				const body: unknown = JSON.parse(json);
				const duplicate = checkMembers
					? repeatedMember(json, checkMembers === true ? undefined : checkMembers)
					: null;
				return { body, duplicate };
			}
			size += value.byteLength;
			if (size > maxBytes) {
				void reader.cancel().catch(() => {});
				return oversizedBody;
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
	request?: { method: string; body: unknown; checkMembers?: MemberCheck },
	maxResponseBytes = maxImageResponseBytes,
) {
	try {
		const headers = new Headers({ Authorization: `Bearer ${key}`, Accept: "application/json" });
		if (request) headers.set("Content-Type", "application/json");
		const response = await read(url, {
			method: request?.method ?? "GET",
			headers,
			...(request && { keepalive: false, body: JSON.stringify(request.body) }),
			redirect: "error",
			signal: AbortSignal.timeout(request ? submitTimeoutMs : statusTimeoutMs),
		});
		// Empty replies and JSON null have no body. A failed read or decode can conceal task data.
		const decoded = await boundedJson(
			response,
			maxResponseBytes,
			request ? (request.checkMembers ?? false) : true,
		).catch(() => undefined);
		const unreadable = decoded === undefined || decoded === oversizedBody;
		const fields = !unreadable ? (decoded?.duplicate ?? undefined) : undefined;
		return {
			ok: response.ok,
			status: response.status,
			category: response.headers.get("X-RateLimit-Category"),
			remaining: response.headers.get("X-RateLimit-Remaining"),
			reset: response.headers.get("X-RateLimit-Reset"),
			retryAfter: response.headers.get("Retry-After"),
			body: unreadable ? null : (decoded?.body ?? null),
			ambiguous: !!fields,
			ambiguousFields: fields,
			ambiguousArray: fields?.size === 1 ? fields.values().next().value : undefined,
			unreadable,
			oversized: decoded === oversizedBody,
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
			unreadable: false,
			ambiguous: false,
			ambiguousFields: undefined,
			ambiguousArray: undefined,
			oversized: false,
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
