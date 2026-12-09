import type { ProviderId } from "../providers/connections";
import { releasedModels, releasedOperations } from "./registry";

/** A job's model as the studio names it, or its model ID when the catalog has no label. */
export function modelName(job: { provider: ProviderId; model: string; operation: string | null }) {
	const entry = releasedOperations.find(
		(entry) =>
			entry.key.provider === job.provider &&
			entry.key.model === job.model &&
			(!job.operation || entry.key.operation === job.operation),
	);
	return releasedModels.find((model) => model.id === entry?.modelId)?.label ?? job.model;
}
