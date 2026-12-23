import { isRecord } from "../connection-check";
import {
	decimalText,
	isTaskId,
	type requestImageJson,
	type TaskBilling,
	type TaskState,
} from "../image-job";
import { conflictingResult } from "../result-links";
import { queryLimit } from "./rate-limits";

export const states: ReadonlyMap<unknown, TaskState> = new Map<unknown, TaskState>([
	["queued", "waiting"],
	["in_progress", "running"],
	["completed", "completed"],
	["failed", "failed"],
]);

/** The `object` values a submit acknowledgement may carry; every status read is `generation.task`. */
export type SubmitObject = "generation.task" | "video";
export const taskObject: readonly SubmitObject[] = ["generation.task"];

/**
 * A task envelope for the exact model. Without a business ID (G11a decision 2) the task ID alone
 * correlates it, and any `client_business_id` it carries is not Siluet's.
 */
export function task(
	value: unknown,
	business: string | null,
	expectedModel: string,
	objects: readonly SubmitObject[] = taskObject,
): (Record<string, unknown> & { id: string }) | null {
	return isRecord(value) &&
		(objects as readonly unknown[]).includes(value.object) &&
		value.model === expectedModel &&
		isTaskId(value.id) &&
		(!("success" in value) || value.success === true) &&
		(business === null || !("client_business_id" in value) || value.client_business_id === business)
		? { ...value, id: value.id }
		: null;
}

export const happyWan = (model: string) => model === "happywan" || model === "happywan-prime";

// A conflicting identity stops tracking even on malformed files and failed tasks.
// When a frame operation requires one clip, an invalid count holds every clip. Only the
// task and result envelopes determine whether billing belongs to this job.
export function consistentTaskIdentity(
	task: Record<string, unknown> & { id: string },
	model: string,
	business: string | null,
	{
		wanMedia,
		acknowledgement = false,
		ignoreBusiness = false,
		checkMetadata = false,
		singleClipEnvelopes,
	}: {
		wanMedia: boolean;
		acknowledgement?: boolean;
		ignoreBusiness?: boolean;
		checkMetadata?: boolean;
		singleClipEnvelopes?: readonly Record<string, unknown>[];
	},
) {
	// errors.md 12–13. A request error can arrive over HTTP 200 on submit or query.
	// A failed task can carry its own error. A nested failure contradicts delivery.
	const consistent = (entry: unknown) =>
		!isRecord(entry) ||
		((!wanMedia ||
			((!acknowledgement || !("error" in entry)) &&
				!("code" in entry) &&
				!("client_request_id" in entry) &&
				!("client_business_id" in entry) &&
				(entry === task ||
					(!acknowledgement && task.status === "failed") ||
					!conflictingResult(entry)))) &&
			(!checkMetadata ||
				entry.object !== "generation.task" ||
				!("id" in entry) ||
				entry.id === task.id) &&
			(!("task_id" in entry) || entry.task_id === task.id) &&
			(!("model" in entry) || entry.model === model) &&
			(!("model_id" in entry) || entry.model_id === model) &&
			(ignoreBusiness ||
				happyWan(model) ||
				!("client_business_id" in entry) ||
				entry.client_business_id === business));
	if (checkMetadata) {
		// Check identity even in discarded pair data. Walk the bounded JSON
		// iteratively so malformed nesting cannot overflow the call stack.
		const pending: unknown[] = [task];
		while (pending.length) {
			const value = pending.pop();
			if (!consistent(value)) return false;
			if (Array.isArray(value) || isRecord(value)) {
				for (const item of Object.values(value)) {
					if (item !== null && typeof item === "object") pending.push(item);
				}
			}
		}
		return true;
	}
	const result = task.result;
	if (singleClipEnvelopes) return singleClipEnvelopes.every(consistent);
	return (
		consistent(task) &&
		consistent(result) &&
		(!isRecord(result) || !Array.isArray(result.data) || result.data.every(consistent))
	);
}

// A conflicting container holds Save. An absent or null format leaves the file to D6.
export function heldFormat(item: unknown, key: "format" | "output_format" = "format") {
	const format = isRecord(item) ? item[key] : null;
	return format != null && (typeof format !== "string" || format.toLowerCase() !== "mp4");
}

export function videoProgress(value: unknown) {
	return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100
		? value
		: null;
}

export function videoBilling(value: unknown, tokens?: unknown): TaskBilling {
	const billing = charge(value);
	return typeof tokens === "number" && Number.isSafeInteger(tokens) && tokens >= 0
		? { ...billing, totalTokens: tokens }
		: billing;
}

function charge(value: unknown): TaskBilling {
	if (isRecord(value) && value.status === "pending") return { status: "pending" };
	if (!isRecord(value) || (value.status !== "settled" && value.status !== "refunded"))
		return { status: "unknown" };
	const amount: TaskBilling = {
		status: value.status,
		credits: decimalText(value.credits),
		usd: decimalText(value.cost_usd),
	};
	if (amount.credits === null && amount.usd === null) return { status: "unknown" };
	if (
		amount.status === "refunded" &&
		![amount.credits, amount.usd].every((n) => n !== null && /^0(?:\.0+)?$/.test(n))
	)
		return { status: "unknown" };
	return amount;
}

export function videoQueryStatus(response: Awaited<ReturnType<typeof requestImageJson>>) {
	const limits = {
		retryAfter: response.retryAfter,
		...queryLimit(response.category, response.remaining, response.reset),
	};
	if (response.status === 401 || response.status === 403)
		return { kind: "paused", reason: "authorization", ...limits } as const;
	if (response.status === 404)
		return { kind: "paused", reason: "missing-task", ...limits } as const;
	if (response.status === 429) return { kind: "temporary", limited: true, ...limits } as const;
	if (!response.ok) return { kind: "temporary", ...limits } as const;
	return limits;
}
