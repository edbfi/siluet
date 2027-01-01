import type { Provider } from "../core/contract";
import { modelKey, type OutputKind } from "../core/model";
import type { Price } from "../core/price";
import { catalogVersion } from "./jobs/price-check";
import { finishMs } from "./jobs/timing";
import { draftOf, reuse } from "./reuse";
import type { Studio } from "./studio";

/** A price that only repeats the provider's words, and says why. */
const withoutRule = ({ rule: _, ...price }: Price): Price => ({
	...price,
	text: `The last charges did not match this price, so Siluet shows no total.\n${price.text}`,
});

/** Home shows a few of each, and leads to the rest. */
const homeJobs = 3;
const homeFiles = 5;

export async function loadHomePage(
	{ access, providerKeys, jobs, gallery }: Studio,
	session?: string,
) {
	const statuses = await providerKeys.statuses();
	return {
		username: await access.username(),
		/** Signing out here does not lock the studio. */
		openElsewhere: access.present().some((digest) => digest !== session),
		connected: statuses.some(({ state }) => state === "connected"),
		unfinished: await jobs.unfinished(homeJobs),
		leaving: await jobs.atLeaving(finishMs),
		recent: await gallery.recent(homeFiles),
	};
}

export async function loadStudioPage(
	{ catalog, drivers, providerKeys, jobs, enhancer, preferences }: Studio,
	output: OutputKind,
) {
	const statuses = await providerKeys.statuses();
	const connection = await enhancer.read();
	const { creativeSuggestions } = await preferences.read();
	const { models, builtAt, needsUpdate } = catalog;
	const unreliable = await jobs.unreliablePrices(builtAt);
	return {
		builtAt,
		enhancer: { ...connection, creativeSuggestions },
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

export async function loadJobPage(
	{ jobs, catalog, drivers, enhancer, preferences }: Studio,
	id: string,
) {
	const job = await jobs.detail(id);
	if (!job) return null;
	const driver = drivers.find(({ id }) => id === job.model.provider);
	const { creativeSuggestions, savePrompts } = await preferences.read();
	const reviewPrompt = !!job.input?.prompt && creativeSuggestions && !!(await enhancer.read()).base;
	return {
		job,
		offer: await jobs.offer(job),
		reviewPrompt,
		savesPrompts: savePrompts,
		...reuse(job, catalog.models, driver?.reservedFields ?? []),
	};
}

/** Read on Edit draft, since prompts and files can disappear while a page is open. */
export async function loadDraft(
	{ jobs, catalog, drivers, attachments }: Studio,
	id: string,
	workspace: string,
) {
	const job = await jobs.detail(id);
	if (!job) return null;
	const driver = drivers.find(({ id }) => id === job.model.provider);
	const retained = await attachments.retained(id);
	if (retained.length)
		await attachments.hold(
			id,
			retained.map((file) => file.id),
			workspace,
		);
	return draftOf(job, catalog.models, driver?.reservedFields ?? [], retained);
}
