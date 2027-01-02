import type { Submitted } from "../core/driver";
import { defaultWaitMs, type Reply } from "./http";

type Failure = { refused: boolean; throttled: boolean; code: string; message?: string };

/**
 * A rate limit permits another paid request only after a clear refusal. Even an unusable task
 * ID can mean that the first request started.
 */
export function submissionFailure(
	reply: Reply,
	task: unknown,
	{ refused, throttled, code, message }: Failure,
): Submitted {
	if (!reply.body || task != null || !refused)
		return { outcome: "unknown", message: message ?? "The provider's reply could not be read." };
	return {
		outcome: "refused",
		message: message ?? "The provider refused the request.",
		code,
		retryAfterMs: throttled ? (reply.retryAfterMs ?? defaultWaitMs) : undefined,
	};
}
