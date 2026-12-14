import { discardDraft, stageFile } from "#lib/server/services/media-staging/http.ts";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = (event) => stageFile(event, "audio");

export const DELETE: RequestHandler = (event) => discardDraft(event);
