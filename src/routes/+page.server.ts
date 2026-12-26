import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals }) => ({
	username: await locals.studio.access.username(),
});
