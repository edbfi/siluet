import { parseMediaPosition } from "#lib/shared/gallery/positioned-layers.ts";
import type { PageServerLoad } from "./$types";

/** The set member the detail view shows; only it loads. */
export const load: PageServerLoad = ({ url }) => ({
	position: parseMediaPosition(url.searchParams.get("position") ?? ""),
});
