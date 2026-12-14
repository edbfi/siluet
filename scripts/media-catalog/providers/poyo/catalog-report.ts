/** The Poyo.ai catalog is the only source projected at a specific Git revision. */
export function catalogSummary(
	pinned: string,
	mode: "drift" | "repin",
	specs?: number,
	pages?: number,
) {
	return mode === "repin"
		? `Pinned: Poyo.ai catalog \`${pinned}\`.`
		: `Pinned: Poyo.ai catalog \`${pinned.slice(0, 7)}\`. Checked the catalog, the docs index, ${specs ?? 0} OpenAPI specs it lists and ${pages ?? 0} watched pages.`;
}

export const reproducedCatalog =
	"**Reproduced.** The upstream matches its recorded SHA-256, and projecting it reproduces both committed projections byte for byte.";
