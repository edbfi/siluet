import { localWavQualified } from "#lib/server/services/file-edit/wav-qualification.ts";
import { discardDraft, stageFile } from "#lib/server/services/media-staging/http.ts";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = (event) =>
	localWavQualified ? stageFile(event, "audio") : new Response(null, { status: 404 });

export const DELETE: RequestHandler = (event) =>
	localWavQualified ? discardDraft(event) : new Response(null, { status: 404 });
