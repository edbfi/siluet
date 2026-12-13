import { localMp4Qualified } from "#lib/server/services/file-edit/mp4-qualification.ts";
import { discardDraft, stageFile } from "#lib/server/services/media-staging/http.ts";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = (event) =>
	localMp4Qualified ? stageFile(event, "video") : new Response(null, { status: 404 });

export const DELETE: RequestHandler = (event) =>
	localMp4Qualified ? discardDraft(event) : new Response(null, { status: 404 });
