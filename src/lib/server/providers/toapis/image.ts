import { isToapisMuseImage } from "../../../shared/media-catalog/muse";
import { seedreamRoutes } from "../../../shared/media-catalog/registry";
import { isHeldSeedream } from "../../../shared/media-catalog/toapis/seedream-holds";
import { type ToapisOrigin, toapisOrigin } from "../../../shared/providers/toapis-origin";
import { type CheckFetch, isRecord } from "../connection-check";
import {
	decimalText,
	imageResultUrl,
	isTaskId,
	type Rejection,
	type ReviewedImageRequest,
	requestImageJson,
	type SetEntry,
	type Submission,
	type TaskBilling,
	type TaskObservation,
	type TaskState,
} from "../image-job";
import { conflictingResult, recordResultLinks, resultLinkUrl } from "../result-links";
import { queryLimit, submitThrottled } from "./rate-limits";
import { linkEnvelopes, toapisImageFiles } from "./result-links";

import { consistentTaskIdentity, task as generationTask } from "./video-task";

const path = seedreamRoutes.toapis.path;
const endpoint = `${toapisOrigin}${path}`;

/** Status reads keep the origin authenticated with the job's original credential revision. */
export type ToapisJobCredential = { readonly key: string; readonly origin: ToapisOrigin };

const states = new Map<unknown, TaskState>([
	["pending", "waiting"],
	["queued", "waiting"],
	["in_progress", "running"],
	["completed", "completed"],
	["failed", "failed"],
]);

// https://docs.toapis.com/docs/en/api-reference/errors
const errors = new Map<unknown, Rejection>([
	["invalid_request", "validation"],
	["invalid_request_error", "validation"],
	["invalid_params", "validation"],
	["InvalidParameter", "validation"],
	["invalid_parameter_error", "validation"],
	["invalid_value", "validation"],
	["invalid_json", "validation"],
	["invalid_image", "validation"],
	["invalid_image_file", "validation"],
	["invalid_private_assets", "validation"],
	["unknown_parameter", "validation"],
	["unsupported_value", "validation"],
	["provider_capability_not_supported", "validation"],
	["not_supported", "validation"],
	["access_denied", "authorization"],
	["authentication_error", "authorization"],
	["insufficient_user_quota", "quota"],
	["quota_not_enough", "quota"],
	["token_quota_not_enough", "quota"],
	["sensitive_words_detected", "filtering"],
	["prompt_blocked", "filtering"],
	["content_policy_violation", "filtering"],
	["content_filter", "filtering"],
	["content_filtered", "filtering"],
]);
/** The documented error codes, which diagnostics keeps without free-text inputs. */
export const toapisErrorCodes: readonly string[] = [...errors.keys()].map(String);

const transient = (status: number) => status >= 500 || status === 408 || status === 429;

function rejection(status: number, body: unknown) {
	if (transient(status)) return null;
	const error = isRecord(body) && isRecord(body.error) ? body.error : null;
	const code = error?.code;
	const noCode = code == null || code === "";
	const reason = errors.get(code) ?? (noCode ? errors.get(error?.type) : null);
	if (reason) return reason;
	if (noCode || code === status) {
		if (status === 401 || status === 403) return "authorization";
	}
	return null;
}

export function billing(value: unknown): TaskBilling {
	if (!isRecord(value) || (value.status !== "settled" && value.status !== "refunded"))
		return { status: "unknown" };
	const credits = decimalText(value.credits);
	const usd = decimalText(value.cost_usd);
	if (
		value.status === "refunded" &&
		((credits !== null && /[1-9]/.test(credits)) || (usd !== null && /[1-9]/.test(usd)))
	)
		return { status: "conflicting" };
	return credits === null || usd === null
		? { status: "unknown" }
		: { status: value.status, credits, usd };
}

export function expiry(value: unknown) {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 8.64e12
		? value * 1000
		: null;
}

function oneImage(result: unknown) {
	if (
		!isRecord(result) ||
		(result.type !== undefined && result.type !== "image") ||
		!Array.isArray(result.data)
	)
		return null;
	const [image] = result.data;
	return result.data.length === 1 && isRecord(image) ? imageResultUrl(image.url) : null;
}

/**
 * An ordered set of up to `count` images, saved by position. `indexed`: the page places each image
 * by its `image_index` and reports failures in `failed_images` (H3 Image); otherwise the array
 * order is the delivery order.
 */
export type ToapisSetResult = { readonly count: number; readonly indexed: boolean };

/** An entry's zero-based request position, or null when it is missing or outside 0…N−1. */
function imageIndex(entry: unknown, count: number) {
	const index = isRecord(entry) ? entry.image_index : undefined;
	return typeof index === "number" && Number.isSafeInteger(index) && index >= 0 && index < count
		? index
		: null;
}

/**
 * A completed set's entries (multi-output image sets spec, "Delivered set"): k ≤ N image entries
 * in `result.data[]`, and on an indexed set each at `image_index` + 1 beside the failures
 * `result.failed_images` places (`minimax-h3-image/generation.md:165–166`). A structural problem
 * holds the whole result: neither an entry nor a failure, more than N entries, a non-image result or
 * entry, or an index that is missing, duplicated or outside 0…N−1. Later positions with neither
 * were not delivered.
 */
function orderedSet(result: unknown, { count, indexed }: ToapisSetResult) {
	const unsupported = { unsupportedImageSet: true } as const;
	if (result == null) return {};
	if (!isRecord(result) || (result.type !== undefined && result.type !== "image"))
		return unsupported;
	const { data } = result;
	const failed = indexed ? (result.failed_images ?? []) : [];
	if (!Array.isArray(data) || !Array.isArray(failed)) return unsupported;
	// Neither an image nor an H3 failure is a structural problem too: nothing to save, by position.
	if (data.length === 0 && failed.length === 0) return unsupported;
	if (data.length + failed.length > count || !data.every(isRecord)) return unsupported;
	if (!indexed)
		return { resultSet: data.map((entry): SetEntry => ({ url: imageResultUrl(entry.url) })) };
	const set: SetEntry[] = Array.from({ length: count }, () => null);
	for (const [entries, entry] of [
		[data, (item: Record<string, unknown>): SetEntry => ({ url: imageResultUrl(item.url) })],
		[failed, (): SetEntry => ({ failed: true })],
	] as const) {
		for (const item of entries) {
			const index = imageIndex(item, count);
			if (index === null || set[index] !== null) return unsupported;
			set[index] = entry(item as Record<string, unknown>);
		}
	}
	while (set.length > 0 && set[set.length - 1] === null) set.pop();
	return { resultSet: set };
}

// The original 5.0 and Lite contracts shared a guide, never a task identity.
const checkSeedream = (model: string) => model === "doubao-seedream-5-0" || isHeldSeedream(model);

// Optional echoes bind the entire observation, including short sets and refunds.
function conflictingSeedreamModel(
	task: Record<string, unknown>,
	model: string,
	duplicates?: ReadonlyMap<string, unknown>,
) {
	if (!checkSeedream(model)) return false;
	const conflicts = (value: unknown) =>
		isRecord(value) &&
		(("model" in value && value.model !== model) ||
			("model_id" in value && value.model_id !== model));
	const result = task.result;
	return (
		["id", "model", "model_id", "result"].some((key) => duplicates?.has(key)) ||
		conflicts(task) ||
		conflicts(result) ||
		(isRecord(result) &&
			[result.data, result.failed_images].some(
				(entries) => Array.isArray(entries) && entries.some(conflicts),
			))
	);
}

export const nanoOfficial = "gemini-nano-banana-2.1-official";

export type ContinuationCheck = Pick<TaskObservation, "retryAfter" | "limited" | "queryAfter"> & {
	kind: "available" | "refused" | "unconfirmed";
	readable?: true;
	expiresAt: number | null;
};

// Muse and Nano continuations bind the whole envelope, including discarded metadata.
// The status guide's failed task (229–247) has no top-level success flag. A separate
// success: false may mean a request error, so it cannot settle a child's refund.
function strictTask(body: Record<string, unknown>, model: string) {
	const envelope = generationTask(body, null, model);
	return (
		envelope !== null &&
		consistentTaskIdentity(envelope, model, null, {
			wanMedia: false,
			checkMetadata: true,
			ignoreBusiness: true,
		})
	);
}

function conflictingNanoOutput(body: Record<string, unknown>) {
	const { result } = body;
	if (!isRecord(result)) return false;
	// A failed task can carry failure details, never a delivery. The status guide
	// (333–337, 467) defines completed as success, so failed_images conflicts there.
	if (body.status === "failed")
		return (
			result.success === true ||
			result.status === "completed" ||
			(result.data != null && (!Array.isArray(result.data) || result.data.length > 0))
		);
	return (
		conflictingResult(result) ||
		(result.failed_images != null &&
			(!Array.isArray(result.failed_images) || result.failed_images.length > 0)) ||
		(Array.isArray(result.data) &&
			result.data.some((item) => isRecord(item) && conflictingResult(item)))
	);
}

// A request error has no task identity. A task carrying an error still needs its own identity.
function requestErrorOnly(body: unknown) {
	// An empty reply or a plain message can leave HTTP as the only evidence. Arrays can hide tasks.
	if (!isRecord(body)) return !Array.isArray(body);
	const error = body.error ?? {};
	return (
		isRecord(error) &&
		(body.success === undefined || body.success === false) &&
		Object.keys(body).every((key) => ["error", "success", "message", "request_id"].includes(key)) &&
		Object.keys(error).every((key) => ["code", "type", "message", "param"].includes(key)) &&
		(error.code == null || typeof error.code === "string" || Number.isSafeInteger(error.code)) &&
		[body.message, body.request_id, error.message, error.param, error.type].every(
			(field) => field == null || typeof field === "string",
		)
	);
}

export function createToapisImage(read: CheckFetch = fetch) {
	return {
		// https://docs.toapis.com/docs/en/api-reference/images/seedream-5.5/generation
		async submit(key: string, request: ReviewedImageRequest): Promise<Submission> {
			if (request.url !== endpoint) return { kind: "unknown" };
			const model = request.body.model;
			const continued = "previous_task_id" in request.body;
			if (continued && (model !== nanoOfficial || !isTaskId(request.body.previous_task_id)))
				return { kind: "unknown" };
			const strict = continued || isToapisMuseImage(model);
			const { ok, status, body, unreadable, retryAfter, category, ambiguousFields } =
				await requestImageJson(read, endpoint, key, {
					...request,
					checkMembers: strict || checkSeedream(model),
				});
			if (strict && ambiguousFields) return { kind: "unknown" };
			if (isRecord(body)) {
				if (Object.hasOwn(body, "id")) {
					return ok &&
						isTaskId(body.id) &&
						(!strict || strictTask(body, model)) &&
						(!continued || !conflictingNanoOutput(body)) &&
						!conflictingSeedreamModel(body, model, ambiguousFields) &&
						body.error == null &&
						(body.success === undefined || body.success === true)
						? { kind: "accepted", taskId: body.id }
						: { kind: "unknown" };
				}
				if (
					body.object === "generation.task" ||
					states.has(body.status) ||
					(body.success !== undefined && body.success !== false)
				)
					return { kind: "unknown" };
			}
			if (strict && (unreadable || !requestErrorOnly(body))) return { kind: "unknown" };
			if (submitThrottled(status, category, body)) return { kind: "throttled", retryAfter };
			const reason = rejection(status, body);
			return reason ? { kind: "rejected", reason } : { kind: "unknown" };
		},
		// generation.md 341–357 and tasks/image-status.md 317–385, checked 2026-12-23.
		// Read capability only. Never return the parent's text, link, errors or billing.
		async continuation(
			{ key, origin }: ToapisJobCredential,
			taskId: string,
		): Promise<ContinuationCheck> {
			const unconfirmed = { kind: "unconfirmed", expiresAt: null, retryAfter: null } as const;
			if (origin !== toapisOrigin || !isTaskId(taskId)) return unconfirmed;
			const { ok, status, body, ambiguous, retryAfter, category, remaining, reset } =
				await requestImageJson(read, `${origin}${path}/${taskId}`, key);
			const result: ContinuationCheck = {
				...unconfirmed,
				retryAfter,
				...queryLimit(category, remaining, reset),
				...(status === 429 && { limited: true }),
			};
			// A matching task can shorten retention even if it explicitly refuses the request.
			if (
				ambiguous ||
				!isRecord(body) ||
				body.id !== taskId ||
				!strictTask({ ...body, success: true }, nanoOfficial)
			)
				return result;
			result.expiresAt = expiry(body.expires_at);
			if (
				!ok ||
				body.error != null ||
				body.status !== "completed" ||
				(body.success !== undefined && body.success !== true) ||
				conflictingNanoOutput(body) ||
				("expires_at" in body && result.expiresAt === null) ||
				!isRecord(body.result) ||
				body.result.type !== "image" ||
				!resultLinkUrl(oneImage(body.result))
			)
				return result;
			const available = body.result.continuation_available;
			if (typeof available === "boolean") result.kind = available ? "available" : "refused";
			else result.readable = true;
			return result;
		},
		// https://docs.toapis.com/docs/en/api-reference/tasks/image-status
		async status(
			{ key, origin }: ToapisJobCredential,
			taskId: string,
			set?: ToapisSetResult,
			model?: string,
			mode?: "continued",
		): Promise<TaskObservation> {
			if (!isTaskId(taskId)) return { kind: "paused", reason: "missing-task", retryAfter: null };
			const response = await requestImageJson(read, `${origin}${path}/${taskId}`, key);
			const { ok, status, body, unreadable, retryAfter, category, remaining, reset, ambiguous } =
				response;
			const quota = queryLimit(category, remaining, reset);
			const task = isRecord(body) ? body : null;
			if (ok && task && model && conflictingSeedreamModel(task, model, response.ambiguousFields))
				return { kind: "paused", reason: "unknown-status", retryAfter, ...quota };
			const responseModel =
				mode === "continued" ? nanoOfficial : isToapisMuseImage(model) ? model : undefined;
			const invalidEnvelope =
				ok && responseModel && (!task || task.id !== taskId || !strictTask(task, responseModel));
			const state = task?.id === taskId ? states.get(task.status) : undefined;
			const error = isRecord(task?.error) ? task.error : null;
			const httpAuth = status === 401 || status === 403;
			const requestOnly = !responseModel || requestErrorOnly(body);
			if (
				responseModel &&
				(ambiguous ||
					(unreadable && !transient(status)) ||
					(!requestOnly && (!ok || (task?.error != null && state !== "failed"))))
			)
				return {
					kind: "paused",
					reason: "unknown-status",
					retryAfter,
					...quota,
					...(status === 429 && { limited: true }),
				};
			const queryError = ok && state !== "failed" && requestOnly;
			if (
				httpAuth ||
				(queryError &&
					(error?.code === 401 ||
						error?.code === 403 ||
						rejection(status, body) === "authorization"))
			)
				return { kind: "paused", reason: "authorization", retryAfter, ...quota };
			if (
				status === 404 ||
				(queryError &&
					(error?.code === 404 ||
						error?.code === "task_not_found" ||
						error?.code === "task_not_exist"))
			)
				return { kind: "paused", reason: "missing-task", retryAfter, ...quota };
			if (invalidEnvelope || (mode === "continued" && task && conflictingNanoOutput(task)))
				return { kind: "paused", reason: "unknown-status", retryAfter, ...quota };
			if (status === 429) return { kind: "temporary", retryAfter, limited: true, ...quota };
			if (!ok || !task) return { kind: "temporary", retryAfter, ...quota };
			if (error && state !== "failed") return { kind: "temporary", retryAfter, ...quota };
			const result = isRecord(task.result) ? task.result : null;
			const outputs = Array.isArray(result?.data) ? result.data : null;
			const hasOutputs = outputs !== null && outputs.length > 0;
			if (!state || (state === "failed" && hasOutputs))
				return { kind: "paused", reason: "unknown-status", retryAfter, ...quota };
			// A single image whose only output failed. A set never reads this: H3 records each failed
			// position instead (spec, "Delivered set"), and the other pages do not document the field.
			const allFailed =
				!responseModel &&
				!set &&
				state === "completed" &&
				outputs?.length === 0 &&
				Array.isArray(result?.failed_images) &&
				result.failed_images.length > 0;
			const observed = allFailed ? "failed" : state;
			const unsupported =
				responseModel &&
				state === "completed" &&
				(result?.type !== "image" || outputs?.length !== 1);
			const observation: TaskObservation = {
				kind: "observed",
				state: observed,
				...(unsupported && { unsupportedImageResult: true as const }),
				...(!unsupported &&
					!set &&
					state === "completed" &&
					outputs &&
					outputs.length > 1 && { multipleImageResult: true as const }),
				...(set && observed === "completed" && orderedSet(task.result, set)),
				failureReason:
					state === "failed" && error?.reason === "reference_media_unreadable"
						? "reference_media_unreadable"
						: null,
				...(state === "failed" &&
					(error?.reason === "service_busy" || error?.reason === "request_rate_limited") && {
						transientFailure: error.reason,
						settlementPending:
							task.billing == null || (isRecord(task.billing) && task.billing.status === "pending"),
					}),
				billing: billing(task.billing),
				resultUrl: observed === "completed" && !set && !unsupported ? oneImage(task.result) : null,
				expiresAt: observed === "completed" ? expiry(task.expires_at) : null,
				retryAfter,
				...quota,
			};
			if (
				!ambiguous &&
				(observed === "completed" || observed === "failed") &&
				(!("object" in task) || task.object === "generation.task")
			)
				recordResultLinks(
					observation,
					{ provider: "toapis", taskId, model: responseModel },
					linkEnvelopes(task, result, !set),
					result && !unsupported ? toapisImageFiles(result, set) : [],
				);
			return observation;
		},
	};
}
