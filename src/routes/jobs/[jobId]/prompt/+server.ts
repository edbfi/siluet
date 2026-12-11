import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";

// Admission requires the owner's bearer and marks the response private, no-store.
export const GET: RequestHandler = async ({ locals: { studio }, params: { jobId } }) => {
	if (!jobId || jobId.length > 128) return new Response(null, { status: 404 });
	try {
		if (!(await studio.jobs.hasPromptClaim(jobId))) return new Response(null, { status: 404 });
		const { prompt, revision, state } = await studio.prompts.fullPrompt(jobId);
		if (state === "unavailable") return new Response(null, { status: 503 });
		if (prompt === null) return new Response(null, { status: 404 });
		return json({ prompt, revision });
	} catch {
		return new Response(null, { status: 503 });
	}
};
