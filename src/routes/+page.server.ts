import { jobsKey } from "#lib/core/contract.ts";
import { loadHomePage } from "#lib/server/pages.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = ({ locals, depends }) => {
	depends(jobsKey);
	return loadHomePage(locals.studio, locals.session?.digest);
};
