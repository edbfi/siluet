import type { QueueKey } from "../../../shared/media-catalog/queue-row";
import projection from "./review-manuals.json";

export type ReviewManualPins = Readonly<Record<string, string>>;

/** Manual evidence belongs to unused Review terms. Existing job contracts keep their row digest. */
export function reviewManualTerms(
	{ provider, model }: Pick<QueueKey, "provider" | "model">,
	pins: ReviewManualPins = projection,
): readonly [string] | readonly [] {
	return provider === "poyo" && Object.hasOwn(pins, model) ? [pins[model]] : [];
}
