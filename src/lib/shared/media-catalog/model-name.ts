import type { ProviderId } from "../providers/connections";
import { releasedModels, releasedOperations } from "./registry";

/** A job's model and operation labels as the studio names them. */
export function modelDisplay(job: {
	provider: ProviderId;
	model: string;
	operation: string | null;
}) {
	const entry = releasedOperations.find(
		(entry) =>
			entry.key.provider === job.provider &&
			entry.key.model === job.model &&
			(!job.operation || entry.key.operation === job.operation),
	);
	return {
		name: releasedModels.find((model) => model.id === entry?.modelId)?.label ?? job.model,
		operation: entry?.label,
	};
}

/** A job's model as the studio names it, or its model ID when the catalog has no label. */
export function modelName(job: Parameters<typeof modelDisplay>[0]) {
	return modelDisplay(job).name;
}

/** The model's label for a sentence, or undefined when the catalog has none. */
export function modelLabel(job: { provider: ProviderId; model: string; operation: string | null }) {
	const name = modelName(job);
	return name === job.model ? undefined : name;
}
