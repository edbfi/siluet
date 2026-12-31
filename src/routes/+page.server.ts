import { jobsKey } from "#lib/jobs/keys.ts";
import { loadHomePage } from "#lib/server/pages.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = ({ locals, depends }) => {
	depends(jobsKey);
	return loadHomePage(locals.studio, locals.session?.digest);
};
