import { error, json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";

/**
 * The cleaning setting and its revision, for a tab deciding whether its copy is stale, and the
 * Save prompts setting with its count and store state, which the dialog re-reads on opening.
 */
export const GET: RequestHandler = async ({ locals }) => {
	if (!locals.owner) error(404);
	const [setting, prompts] = await Promise.all([
		locals.studio.cleaning.read().catch(() => null),
		locals.studio.prompts.status().catch(() => null),
	]);
	if (!setting) error(503);
	return json(
		{
			...setting,
			prompts: prompts && {
				enabled: prompts.enabled,
				revision: prompts.revision,
				count: prompts.count,
				state: prompts.state,
			},
		},
		{ headers: { "cache-control": "no-store" } },
	);
};
