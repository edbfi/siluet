import type { Provider } from "../composer/models";
import type { OutputKind } from "../core/model";
import { reuse } from "../jobs/reuse";
import type { Studio } from "./studio";

export async function loadStudioPage(
	{ catalog, drivers, providerKeys }: Studio,
	output: OutputKind,
) {
	const statuses = await providerKeys.statuses();
	const { models, builtAt, needsUpdate } = catalog;
	return {
		builtAt,
		needsUpdate,
		models: models
			.filter((spec) => spec.output === output)
			// Examples are for checking the catalog, and they are long.
			.map((spec) => ({ ...spec, examples: [] })),
		providers: drivers.map(
			({ id, name, reservedFields }): Provider => ({
				id,
				name,
				reservedFields,
				connected: statuses.some((status) => status.id === id && status.state === "connected"),
			}),
		),
	};
}

export async function loadJobPage({ jobs, catalog, drivers }: Studio, id: string) {
	const job = await jobs.detail(id);
	if (!job) return null;
	const driver = drivers.find(({ id }) => id === job.model.provider);
	return { job, ...reuse(job, catalog.models, driver?.reservedFields ?? []) };
}
