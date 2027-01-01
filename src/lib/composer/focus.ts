import type { Path } from "#lib/core/form/request.ts";

/** Opens what folds the field away and focuses its control, or that of the field around it. */
export function goTo(path: Path) {
	for (let depth = path.length; depth > 0; depth--) {
		const place = CSS.escape(JSON.stringify(path.slice(0, depth)));
		const row = document.querySelector<HTMLElement>(`[data-field="${place}"]`);
		if (!row) continue;
		const folded = row.closest("details");
		if (folded) folded.open = true;
		const control =
			row.querySelector<HTMLElement>("input, select, textarea, [role=switch]") ??
			// Not the one that unfolds the help.
			row.querySelector<HTMLElement>("button:not([aria-expanded])");
		control?.focus({ preventScroll: true });
		// A tall list may already straddle the viewport. Bring its control above the sticky Send bar.
		row.scrollIntoView({ block: "nearest" });
		control?.scrollIntoView({ block: "nearest" });
		return;
	}
}
