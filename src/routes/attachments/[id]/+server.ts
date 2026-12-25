import { json } from "@sveltejs/kit";
import { fileNameHeader, unchangedHeader } from "#lib/jobs/types.ts";
import { refuse } from "#lib/server/jobs/refused.ts";
import type { RequestHandler } from "./$types";

/** The file's own name, for messages only. */
function nameFrom(header: string | null) {
	try {
		return decodeURIComponent(header ?? "").slice(0, 200) || "This file";
	} catch {
		return "This file";
	}
}

export const POST: RequestHandler = ({ locals, params, request }) => {
	const { headers, body, signal } = request;
	const length = headers.get("content-length");
	return locals.studio.attachments
		.receive(params.id, body, {
			name: nameFrom(headers.get(fileNameHeader)),
			size: length && /^\d+$/.test(length) ? Number(length) : null,
			unchanged: headers.get(unchangedHeader) === "true",
			signal,
		})
		.then(json, refuse);
};

export const DELETE: RequestHandler = async ({ locals, params }) => {
	await locals.studio.attachments.release(params.id);
	return new Response(null, { status: 204 });
};
