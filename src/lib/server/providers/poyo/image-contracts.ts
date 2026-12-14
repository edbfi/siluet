// The server's reader of each derived Poyo.ai image row's contract digest (image-contracts.json,
// written by `bun run catalog:derive`). Review and the claim bind it; the browser never reads it,
// so it stays out of the image rows the composer ships with.
import type { QueueKey } from "../../../shared/media-catalog/queue-row";
import projection from "./image-contracts.json";

const digests = projection as Readonly<Record<string, string>>;

/** The current contract digest of an image row's exact key, or undefined when none is eligible. */
export function imageContract(key: QueueKey): string | undefined {
	if (key.provider !== "poyo") return undefined;
	const id = `${key.model} ${key.operation}`;
	return Object.hasOwn(digests, id) ? digests[id] : undefined;
}
