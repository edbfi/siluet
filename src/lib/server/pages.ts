import type { Provider } from "../composer/models";
import { modelKey, type OutputKind } from "../core/model";
import type { Price } from "../core/price";
import { reuse } from "../jobs/reuse";
import { catalogVersion } from "./jobs/price-check";
import type { Studio } from "./studio";

/** A price that only repeats the provider's words, and says why. */
const withoutRule = ({ rule: _, ...price }: Price): Price => ({
	...price,
	text: `The last charges did not match this price, so Siluet shows no total.\n${price.text}`,
});

export async function loadStudioPage(
	{ catalog, drivers, providerKeys, jobs }: Studio,
	output: OutputKind,
) {
	const statuses = await providerKeys.statuses();
	const { models, builtAt, needsUpdate } = catalog;
	const unreliable = await jobs.unreliablePrices(builtAt);
	return {
		builtAt,
		version: catalogVersion(builtAt, unreliable),
		needsUpdate,
		models: models
			.filter((spec) => spec.output === output)
			// Examples are for checking the catalog, and they are long.
			.map((spec) => ({
				...spec,
				examples: [],
				...(spec.price && unreliable.has(modelKey(spec)) ? { price: withoutRule(spec.price) } : {}),
			})),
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
