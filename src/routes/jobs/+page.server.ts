import { jobsKey } from "#lib/jobs/live.svelte.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, url, depends }) => {
	depends(jobsKey);
	const after = url.searchParams.get("after") ?? undefined;
	return { ...(await locals.studio.jobs.list(after)), after };
};
