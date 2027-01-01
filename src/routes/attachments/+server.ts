import { workspaceId } from "#lib/server/http/workspace.ts";
import type { RequestHandler } from "./$types";

export const DELETE: RequestHandler = async ({ locals, request }) => {
	await locals.studio.attachments.releaseWorkspace(workspaceId(request));
	return new Response(null, { status: 204 });
};
