import type { ProviderId } from "../../../shared/providers/connections";
import { retryTime } from "../../db/provider-gate";
import type { TaskObservation } from "../../providers/image-job";

const limitedBackoffMs = 60_000;

// One count per provider for the lifetime of this tracker. Only the deadline survives restart.
export function queryHolds() {
	const count: Record<ProviderId, number> = { poyo: 0, toapis: 0 };
	return (
		provider: ProviderId,
		observation: TaskObservation,
		finished: number,
		interval: number,
	) => {
		const limited = observation.limited === true;
		count[provider] = limited ? count[provider] + 1 : 0;
		// Poyo.ai recommends 1s, 2s, 4s, 8s after a 429. ToAPIs recommends
		// exponential backoff after 429 or 503. See the sources in db/provider-gate.
		// Cap consecutive 429 backoff at one minute. Never cap a provider's Retry-After.
		return Math.max(
			observation.queryAfter ?? 0,
			limited || observation.kind === "temporary" ? retryTime(observation.retryAfter, finished) : 0,
			limited ? finished + Math.min(limitedBackoffMs, interval * 2 ** count[provider]) : 0,
		);
	};
}
