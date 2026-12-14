import { isPoyoHappyWan } from "../../../shared/media-catalog/poyo-happywan";
import type { QueueKey } from "../../../shared/media-catalog/queue-row";
import { happyWanManual } from "./catalog/video/happywan";
import { isPoyoKling4, kling4Manual } from "./catalog/video/kling4";
import projection from "./review-manuals.json";

export type ReviewManualPins = Readonly<Record<string, string>>;

/** Manual evidence belongs to unused Review terms. Existing job contracts keep their row digest. */
export function reviewManualTerms(
	{ provider, model }: Pick<QueueKey, "provider" | "model">,
	pins: ReviewManualPins = projection,
): readonly [string] | readonly [] {
	return provider === "poyo" && Object.hasOwn(pins, model) ? [pins[model]] : [];
}

export function reviewManualProblem(key: QueueKey, pins?: ReviewManualPins) {
	if (isPoyoHappyWan(key) && reviewManualTerms(key, pins)[0] !== happyWanManual.sha256)
		return "HappyWan documentation changed. Review is required.";
	if (isPoyoKling4(key) && reviewManualTerms(key, pins)[0] !== kling4Manual.sha256)
		return "Kling 4.0 documentation changed. Review is required.";
	return null;
}
