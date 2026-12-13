import { json } from "@sveltejs/kit";
import { isRecord } from "#lib/server/providers/connection-check.ts";
import { ownerScope } from "#lib/server/services/media-staging/http.ts";
import { opaqueId } from "#lib/server/services/media-staging/opaque-id.ts";
import type { RequestHandler } from "./$types";

/** Preview only reads the last claim. An edit invalidates older intents even before Review. */
export const POST: RequestHandler = async (event) => {
	const scope = ownerScope(event);
	if (!scope) return new Response(null, { status: 401 });
	if (event.request.headers.get("content-type")?.split(";")[0].trim() !== "application/json")
		return new Response(null, { status: 415 });
	const body: unknown = await event.request.json().catch(() => null);
	if (
		!isRecord(body) ||
		!opaqueId(body.composer) ||
		typeof body.revision !== "number" ||
		!Number.isSafeInteger(body.revision) ||
		body.revision < 0
	)
		return json({ error: "invalid" }, { status: 400 });
	const draft = { ...scope, composer: body.composer, revision: body.revision };
	const fields = Object.keys(body).length;
	if (event.url.searchParams.has("preview")) {
		if (fields !== 3 || !opaqueId(body.preview)) return json({ error: "invalid" }, { status: 400 });
		return json(await event.locals.studio.previewComposer(draft, body.preview));
	}
	if (fields !== (body.close === true ? 3 : 2)) return json({ error: "invalid" }, { status: 400 });
	const status = await event.locals.studio.updateComposer(draft, body.close === true);
	return status === "ok"
		? new Response(null, { status: 204 })
		: json({ error: status }, { status: status === "busy" ? 503 : 409 });
};
