import { json, type RequestEvent } from "@sveltejs/kit";
import { decimalOption } from "../../../shared/image-studio/decimal";
import { isFlashFrame } from "../../../shared/media-catalog/flash-frames";
import { isFrameOperation } from "../../../shared/media-catalog/frame-roles";
import { isGeminiOmniFrame } from "../../../shared/media-catalog/gemini-omni";
import { isHailuoFrame } from "../../../shared/media-catalog/hailuo";
import { isHappyHorseGeneration } from "../../../shared/media-catalog/happyhorse";
import { isSeedance2Frame } from "../../../shared/media-catalog/seedance-2-frames";
import { isGrokFrame } from "../../../shared/media-catalog/toapis-grok-frames";
import { miniTextKey } from "../../../shared/media-catalog/toapis-mini";
import { seedanceReferenceKind } from "../../../shared/video-studio/seedance-references";
import { isRecord } from "../../providers/connection-check";
import { parseComposer } from "../file-edit/draft-review";

const textOrFrames = (operation: unknown) =>
	operation === "text-to-video" || (typeof operation === "string" && isFrameOperation(operation));

/** Request.json() rounds before validation. Check submitted decimal options and video integers,
 * keeping the batch intact so even an invalid edit observes its revision. */
export async function readDraft(request: Request, media: "image" | "video"): Promise<unknown> {
	const raw = await request.text().catch(() => null);
	if (raw === null) return null;
	try {
		const lossy = new WeakSet<object>();
		const lossyInteger = new WeakSet<object>();
		const body: unknown = JSON.parse(
			raw,
			function (this: object, key, value, context?: { source?: string }) {
				if (typeof value !== "number") return value;
				if (
					media === "video" &&
					(key === "duration" || key === "seed" || key === "count" || key === "retryLimit")
				) {
					if (decimalOption(context?.source ?? "") !== value) {
						lossyInteger.add(this);
						// A rounded fraction must never select Smart in nested ToAPIs options.
						if (key === "duration" && value === -1) lossy.add(this);
					}
				} else if (
					(key === "metadata.temperature" ||
						key === "metadata.topP" ||
						(media === "video" && key === "metadata.cfg_scale")) &&
					decimalOption(context?.source ?? "") !== value
				)
					lossy.add(this);
				return value;
			},
		);
		if (!isRecord(body) || !isRecord(body.operationKey) || !isRecord(body.draft)) return body;
		const key = body.operationKey;
		const toapis = key.provider === "toapis";
		const nestedIntegers =
			isGrokFrame(key) ||
			isGeminiOmniFrame(key) ||
			isHappyHorseGeneration(key) ||
			isHailuoFrame(key) ||
			isSeedance2Frame(key) ||
			isFlashFrame(key) ||
			(toapis &&
				key.model === miniTextKey.model &&
				key.route === miniTextKey.route &&
				(textOrFrames(key.operation) || seedanceReferenceKind(key) !== null));
		const options = body.draft.options;
		if (
			toapis &&
			isRecord(options) &&
			(lossy.has(options) || (nestedIntegers && lossyInteger.has(options)))
		)
			body.draft.options = null;
		// Count and retry limit live on the envelope, even when generation options are nested.
		if (
			media === "video" &&
			(nestedIntegers ||
				key.operation === "video-extension" ||
				(toapis && key.model === "seedance-2-5" && textOrFrames(key.operation))) &&
			(lossyInteger.has(body.draft) || lossyInteger.has(body))
		)
			body.draft = null;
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
