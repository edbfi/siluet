import { jobsKey } from "#lib/core/contract.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, depends }) => {
	depends(jobsKey);
	const { jobs, drivers } = locals.studio;
	return { ...(await jobs.list()), providers: drivers.map(({ id, name }) => ({ id, name })) };
};
