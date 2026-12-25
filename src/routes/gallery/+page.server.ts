import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals }) => ({
	items: await locals.studio.media.list(),
});
