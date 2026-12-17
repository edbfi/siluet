import { json, type RequestEvent } from "@sveltejs/kit";
import { decimalOption } from "../../../shared/image-studio/decimal";
import { geminiOutput } from "../../../shared/media-catalog/gemini-output";
import { geminiThinking } from "../../../shared/media-catalog/gemini-thinking";
import { isRecord } from "../../providers/connection-check";
import { parseComposer } from "../file-edit/draft-review";

/** Request.json() rounds before validation. Check video numbers and numeric image settings,
 * keeping the batch intact so even an invalid edit observes its revision. */
export async function readDraft(request: Request, media: "image" | "video"): Promise<unknown> {
	const raw = await request.text().catch(() => null);
	if (raw === null) return null;
	try {
		const lossy = new WeakSet<object>();
		const body: unknown = JSON.parse(
			raw,
			function (this: object, key, value, context?: { source?: string }) {
				if (typeof value !== "number") return value;
				const check =
					media === "video" ||
					key === "metadata.temperature" ||
					key === "metadata.topP" ||
					key === geminiOutput.quality ||
					key === geminiThinking.budget;
				if (check && decimalOption(context?.source ?? "") !== value) lossy.add(this);
				return value;
			},
		);
		if (!isRecord(body) || !isRecord(body.operationKey) || !isRecord(body.draft)) return body;
		const options = body.draft.options;
		if (media === "video" && (lossy.has(body) || lossy.has(body.draft))) body.draft = null;
		else if (
			(media === "video" || body.operationKey.provider === "toapis") &&
			isRecord(options) &&
			lossy.has(options)
		)
			body.draft.options = null;
		return body;
	} catch {
		// If the reviver cannot finish, recover only the fields needed to supersede
		// the previous Review. Never submit the unvalidated draft.
		try {
			const envelope: unknown = JSON.parse(raw);
			if (isRecord(envelope) && "batch" in envelope) {
				const { batch, count, retryLimit } = envelope;
				return { batch, count, retryLimit };
			}
		} catch {
			return null;
		}
		return null;
	}
}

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
	const value = await readDraft(request, media);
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
