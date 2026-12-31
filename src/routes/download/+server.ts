import { error } from "@sveltejs/kit";
import { Refused } from "#lib/server/refused.ts";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = async ({ locals, request }) => {
	const code = (await request.formData()).get("code");
	const { studio, onBytes } = locals;
	const download = typeof code === "string" ? studio.media.download(request, code, onBytes) : null;
	const response = await download?.catch((reason) => {
		// The browser has left the page for this answer, so it is shown as one.
		throw reason instanceof Refused ? error(reason.status, reason.message) : reason;
	});
	return response || error(401, "This download has expired. Go back and start it again.");
};
