import { parseSetPosition } from "#lib/shared/gallery/image-set.ts";
import type { PageServerLoad } from "./$types";

/** The set member the detail view shows; only it loads. */
export const load: PageServerLoad = ({ url }) => ({
	position: parseSetPosition(url.searchParams.get("position") ?? ""),
});
