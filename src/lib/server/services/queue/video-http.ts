import { json, type RequestEvent } from "@sveltejs/kit";
import { parseVideo } from "../../../shared/video-studio/request";
import { parseDerivedVideoRequest } from "./derived-video";
import { queueEnvelope, queueResponse } from "./draft-http";

export async function videoAction(event: RequestEvent, action: "review" | "submit") {
	const parsed = await queueEnvelope(event, action, "video");
	if (parsed instanceof Response) return parsed;
	const { owner, value, editor } = parsed;
	// Released operations parse first; any other Poyo.ai text-to-video key is a derived row.
	const input = parseVideo(value);
	const derived = input ? null : parseDerivedVideoRequest(value, action);
	if (!input && !derived) return json({ error: "invalid" }, { status: 400 });
	const result = input
		? await event.locals.studio.videoQueue[action](owner, input, editor)
		: await event.locals.studio.derivedVideoQueue[action](
				owner,
				derived as NonNullable<typeof derived>,
				editor,
			);
	return queueResponse(result);
}
