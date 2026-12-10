import { isRecord } from "../connection-check";

export function submitThrottled(status: number, category: string | null, body: unknown) {
	return (
		status === 429 &&
		category === "async_submit" &&
		isRecord(body) &&
		(body.success === undefined || body.success === false) &&
		isRecord(body.error) &&
		body.error.code === "rate_limit_exceeded" &&
		Object.keys(body.error).every((key) => ["type", "message", "code", "param"].includes(key)) &&
		Object.keys(body).every((key) => ["error", "message", "success"].includes(key))
	);
}

// ToAPIs lists Reset without units. Only a ten-digit value on a depleted query
// bucket is interpreted as Unix seconds. This is a local fixture assumption.
export function queryLimit(
	category: string | null,
	remaining: string | null,
	reset: string | null,
) {
	return category === "async_query" && remaining === "0" && reset && /^\d{10}$/.test(reset)
		? { queryAfter: Number(reset) * 1000 }
		: {};
}

/**
 * An upload refused by a rate limiter: the error envelope's `rate_limit_exceeded` or
 * `rate_limit_unavailable`, in the nested `error` with or without `success`. Any category is
 * accepted because the upload's category is undocumented (SPEC-upload-activity, "Rate limits").
 */
export function uploadThrottled(_status: number, _category: string | null, body: unknown) {
	if (!isRecord(body) || (body.success !== undefined && body.success !== false)) return false;
	const error = isRecord(body.error) ? body.error : null;
	const code = error?.code ?? body.code ?? body.error;
	return code === "rate_limit_exceeded" || code === "rate_limit_unavailable";
}

/**
 * A depleted bucket's reset, as in `queryLimit`: only `Remaining` 0 with a ten-digit `Reset`,
 * read as Unix seconds, sets a hold, capped at 10 minutes from now. Any category.
 */
export function uploadLimit(remaining: string | null, reset: string | null, now: number) {
	if (remaining !== "0" || !reset || !/^\d{10}$/.test(reset)) return undefined;
	const until = Number(reset) * 1000;
	return until > now ? Math.min(until, now + 10 * 60_000) : undefined;
}
