import { json, type RequestEvent } from "@sveltejs/kit";
import { parseDerivedRequest } from "./derived";
import { queueEnvelope, queueResponse } from "./draft-http";
import { parseQueueRequest } from "./request";

export async function queueAction(event: RequestEvent, operation: "review" | "submit") {
	const parsed = await queueEnvelope(event, operation, "image");
	if (parsed instanceof Response) return parsed;
	const { owner, value, editor } = parsed;
	// Released operations parse first; any other Poyo.ai image key is a derived row.
	const input = parseQueueRequest(value, operation) ?? parseDerivedRequest(value, operation);
	if (!input) return json({ error: "invalid" }, { status: 400 });
	const result = await event.locals.studio.queue[operation](owner, input, editor);
	return queueResponse(result);
}
