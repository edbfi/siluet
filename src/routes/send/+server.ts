import { json } from "@sveltejs/kit";
import { parseSend } from "#lib/server/jobs/send.ts";
import { refuse } from "#lib/server/refused.ts";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = async ({ locals, request }) => {
	try {
		return json(await locals.studio.jobs.send(parseSend(await request.json().catch(() => null))));
	} catch (reason) {
		return refuse(reason);
	}
};
