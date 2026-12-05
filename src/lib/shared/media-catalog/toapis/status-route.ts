import type { PageQuote, StatusRoute } from "./descriptor";

// A task ID after the generations route: `{task_id}`, `TASK_ID` or an example ID.
const named = /\/v1\/images\/generations\/[^\s"'`)\\]+/;
const linked = /\]\([^)]*\/tasks\/image-status\)/;
const layer = /layer/i;

/**
 * The lines of a page's Markdown that name the image status route (`GET
 * /v1/images/generations/{id}`) or link the image-status page. A line about layer mode, or under a
 * heading about it, counts as neither: it does not document ordinary generation.
 */
export function statusRoute(markdown: string): StatusRoute {
	const names: PageQuote[] = [];
	const links: PageQuote[] = [];
	// The level of the heading that opened a layer section, until a heading at that level or above.
	let layerLevel: number | undefined;
	for (const [index, text] of markdown.split("\n").entries()) {
		const heading = /^(#{1,6}) /.exec(text)?.[1].length;
		if (heading !== undefined && (layerLevel === undefined || heading <= layerLevel))
			layerLevel = layer.test(text) ? heading : undefined;
		if (layerLevel !== undefined || layer.test(text)) continue;
		const quote = { line: index + 1, quote: text.trim() };
		if (named.test(text)) names.push(quote);
		if (linked.test(text)) links.push(quote);
	}
	return { names, links };
}

/** Naming or linking the status route each admit a key (S:587). */
export const routeEvidenced = (status: StatusRoute) =>
	status.names.length > 0 || status.links.length > 0;
