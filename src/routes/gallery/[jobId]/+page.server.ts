import { exportNote } from "#lib/server/services/gallery/export-note.ts";
import { memberReasonText } from "#lib/shared/gallery/image-set.ts";
import { parseMediaPosition } from "#lib/shared/gallery/positioned-layers.ts";
import type { PageServerLoad } from "./$types";

const copy = {
	reasons: memberReasonText,
	exports: exportNote,
	large:
		"Opening this large image can use a lot of memory. Export it to save a copy without loading it in this tab.",
};

/** The set member the detail view shows; only it loads. */
export const load: PageServerLoad = ({ url }) => ({
	position: parseMediaPosition(url.searchParams.get("position") ?? ""),
	copy,
});
