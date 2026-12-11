import { error, json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";

/** Check the committed setting without opening or counting the saved drafts. */
export const GET: RequestHandler = async ({ locals }) => {
	const setting = await locals.studio.prompts.storage().catch(() => null);
	if (!setting) error(503);
	return json({ ...setting, startupId: locals.studio.startupId });
};
