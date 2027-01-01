import { json } from "@sveltejs/kit";
import { fileNameHeader, unchangedHeader } from "#lib/core/contract.ts";
import { workspaceId } from "#lib/server/http/workspace.ts";
import { Refused, refuse } from "#lib/server/refused.ts";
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
	const { headers } = request;
	const { access, attachments } = locals.studio;
	const name = nameFrom(headers.get(fileNameHeader));
	// Nothing of a browser that has left may make a job start.
	const ended = access.ended(locals.session?.digest ?? "");
	const flow = new TransformStream<Uint8Array, Uint8Array>({
		transform(part, next) {
			locals.onBytes();
			next.enqueue(part);
		},
	});
	const body = request.body?.pipeThrough(flow) ?? null;
	const length = headers.get("content-length");
	return attachments
		.receive(params.id, body, {
			workspace: workspaceId(request),
			name,
			size: length && /^\d+$/.test(length) ? Number(length) : null,
			unchanged: headers.get(unchangedHeader) === "true",
			signal: AbortSignal.any([request.signal, ended]),
		})
		.catch((error) => {
			if (!ended.aborted || error instanceof Refused) throw error;
			throw new Refused(409, `Your sign-in changed before ${name} arrived. Try again.`);
		})
		.then(json, refuse);
};

export const DELETE: RequestHandler = async ({ locals, params, request }) => {
	await locals.studio.attachments.release(params.id, workspaceId(request));
	return new Response(null, { status: 204 });
};
