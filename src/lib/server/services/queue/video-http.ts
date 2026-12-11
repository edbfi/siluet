import { json, type RequestEvent } from "@sveltejs/kit";
import { parseVideo } from "../../../shared/video-studio/request";
import { parseDerivedVideoRequest } from "./derived-video";

export async function videoAction({ request, locals }: RequestEvent, action: "review" | "submit") {
	if (!locals.owner) return json({ error: "unauthorized" }, { status: 401 });
	if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json")
		return json({ error: "invalid" }, { status: 415 });
	const value = await request.json().catch(() => null);
	// Released operations parse first; any other Poyo.ai text-to-video key is a derived row.
	const input = parseVideo(value);
	const derived = input ? null : parseDerivedVideoRequest(value, action);
	if (!input && !derived) return json({ error: "invalid" }, { status: 400 });
	const result = input
		? await locals.studio.videoQueue[action](locals.owner, input)
		: await locals.studio.derivedVideoQueue[action](
				locals.owner,
				derived as NonNullable<typeof derived>,
			);
	return json(result, {
		status:
			"error" in result
				? result.error === "cooldown"
					? 429
					: result.error === "stale"
						? 409
						: // Shutting down: nothing was sent, and the owner stays signed in.
							result.error === "closing"
							? 503
							: 400
				: 200,
	});
}
