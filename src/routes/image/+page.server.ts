import { loadStudioPage } from "#lib/server/pages.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = ({ locals }) => loadStudioPage(locals.studio, "image");
