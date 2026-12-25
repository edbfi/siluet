import { error } from "@sveltejs/kit";
import { jobsKey } from "#lib/jobs/live.svelte.ts";
import { loadJobPage } from "#lib/server/pages.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, params, depends }) => {
	depends(jobsKey);
	return (
		(await loadJobPage(locals.studio, params.id)) ?? error(404, "This job is not here any more.")
	);
};
