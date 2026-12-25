import type { Provider } from "../composer/models";
import type { ModelSpec, OutputKind } from "../core/model";
import { reuse } from "../jobs/reuse";
import type { GalleryItem, JobDetail, JobSummary, Page } from "../jobs/types";
import type { Studio } from "./studio";

/** What the pages read. Lists take the cursor of the page to return. */
export type PageSources = {
	jobs: {
		list(after?: string): Promise<Page<JobSummary>>;
		detail(id: string): Promise<JobDetail | null>;
	};
	gallery: {
		list(after?: string): Promise<Page<GalleryItem>>;
		remove(id: string): Promise<void>;
	};
	catalog: {
		models(): Promise<{ models: ModelSpec[]; builtAt: string; needsUpdate: boolean }>;
	};
};

export async function loadStudioPage(
	{ catalog, drivers, providerKeys }: Studio,
	output: OutputKind,
) {
	const [{ models, builtAt, needsUpdate }, statuses] = await Promise.all([
		catalog.models(),
		providerKeys.statuses(),
	]);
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
	const [job, { models }] = await Promise.all([jobs.detail(id), catalog.models()]);
	if (!job) return null;
	const driver = drivers.find(({ id }) => id === job.model.provider);
	return { job, ...reuse(job, models, driver?.reservedFields ?? []) };
}
