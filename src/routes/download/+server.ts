import { error } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = async ({ locals, request }) => {
	const code = (await request.formData()).get("code");
	const response = typeof code === "string" && (await locals.studio.media.download(request, code));
	return response || error(401, "This download has expired. Go back and start it again.");
};
