import { error, json } from "@sveltejs/kit";
import { maxDownloadFiles } from "#lib/core/media.ts";
import { refuse } from "#lib/server/refused.ts";
import type { RequestHandler } from "./$types";

/** Answers `{ ids }` with a code that downloads these files once. */
export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.session) error(401);
	const ids: unknown = (await request.json().catch(() => null))?.ids;
	if (!Array.isArray(ids) || !ids.length || !ids.every((id) => typeof id === "string"))
		error(400, "Name the files to download.");
	if (ids.length > maxDownloadFiles)
		error(413, `Siluet downloads up to ${maxDownloadFiles} files at once.`);
	return locals.studio.media
		.createCode(ids, locals.session.digest, request.signal)
		.then((code) => json({ code }), refuse);
};
