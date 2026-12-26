import { modelsKey } from "#lib/jobs/live.svelte.ts";
import { loadStudioPage } from "#lib/server/pages.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = ({ locals, depends }) => {
	depends(modelsKey);
	return loadStudioPage(locals.studio, "image");
};
