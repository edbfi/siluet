import { json } from "@sveltejs/kit";
import { isLibrarySearch } from "#lib/server/library.ts";
import { Refused, refuse } from "#lib/server/refused.ts";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = async ({ locals, request }) => {
	const { studio, session } = locals;
	const ended = studio.access.ended(session?.digest ?? "");
	try {
		const input: unknown = await request.json().catch(() => null);
		if (!isLibrarySearch(input)) throw new Refused(400, "Check the search filters.");
		const signal = AbortSignal.any([request.signal, ended]);
		const page = await studio[input.view].list(input, signal);
		return json(page, { headers: { "cache-control": "no-store" } });
	} catch (reason) {
		return refuse(reason);
	}
};
