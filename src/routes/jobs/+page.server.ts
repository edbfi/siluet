import type { PageServerLoad } from "./$types";

/** The page has no data, but loading it checks the session. */
export const load: PageServerLoad = () => ({});
