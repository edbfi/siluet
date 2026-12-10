import type { PageServerLoad } from "./$types";

/** No data: a server load makes the client request it, and admission checks that request. */
export const load: PageServerLoad = () => ({});
