import { modelsKey } from "#lib/core/contract.ts";
import { loadStudioPage } from "#lib/server/pages.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = ({ locals, depends }) => {
	depends(modelsKey);
	return loadStudioPage(locals.studio, "image");
};
