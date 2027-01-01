import { json } from "@sveltejs/kit";
import { workspaceId } from "#lib/server/http/workspace.ts";
import { loadDraft } from "#lib/server/pages.ts";
import { refuse } from "#lib/server/refused.ts";
import type { RequestHandler } from "./$types";

const gone = () => json({ message: "This job is no longer here." }, { status: 404 });

/** The price or why the request needs review. No request text leaves the server. */
export const GET: RequestHandler = async ({ locals, params }) => {
	const { jobs } = locals.studio;
	const job = await jobs.detail(params.id);
	return job ? json(await jobs.offer(job)) : gone();
};

/** Opening a draft keeps its saved inputs in use. */
export const POST: RequestHandler = async ({ locals, params, request }) => {
	try {
		const draft = await loadDraft(locals.studio, params.id, workspaceId(request));
		return draft ? json(draft) : gone();
	} catch (reason) {
		return refuse(reason);
	}
};
