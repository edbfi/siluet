import { json, type RequestEvent } from "@sveltejs/kit";
import { isRecord } from "../../providers/connection-check";
import { parseComposer } from "../file-edit/draft-review";

/** Remove only the authenticated batch envelope. Each operation still parses its entire request. */
export async function queueEnvelope(
	{ request, locals }: RequestEvent,
	action: "review" | "submit",
	media: "image" | "video",
) {
	const owner = locals.owner;
	if (!owner) return json({ error: "unauthorized" }, { status: 401 });
	if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json")
		return json({ error: "invalid" }, { status: 415 });
	const value: unknown = await request.json().catch(() => null);
	if (!isRecord(value) || !("batch" in value)) return { owner, value };
	const { batch, ...rest } = value;
	const composer = parseComposer(batch, action);
	if (
		!locals.session ||
		locals.session.username !== owner ||
		!composer ||
		composer.attachments.length ||
		("acceptUploadCost" in composer &&
			(composer.acceptUploadCost || composer.terms.requiresUploadConsent)) ||
		rest.count !== 1 ||
		rest.retryLimit !== 0
	)
		return json({ error: "invalid" }, { status: 400 });
	const editor = { ...composer, session: locals.session.digest };
	// Even an unfinished edit invalidates an older unused Review. A submit must first
	// check exact replay, so only Review observes the composer at this point.
	if (action === "review") {
		const queue = media === "image" ? locals.studio.queue : locals.studio.videoQueue;
		const error = await queue.observe(owner, editor);
		if (error) return queueResponse({ error });
	}
	return { owner, value: rest, editor };
}

export function queueResponse(result: object) {
	if (!("error" in result)) return json(result);
	const status =
		result.error === "cooldown"
			? 429
			: result.error === "stale"
				? 409
				: result.error === "closing" || result.error === "busy" || result.error === "dispatch-full"
					? 503
					: 400;
	return json(result, { status });
}
