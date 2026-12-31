import { error } from "@sveltejs/kit";
import { isLockAfter } from "#lib/core/contract.ts";
import type { RequestHandler } from "./$types";

export const PUT: RequestHandler = async ({ locals, request }) => {
	const minutes: unknown = await request.json().catch(() => null);
	if (!isLockAfter(minutes)) error(400, "Choose one of the times.");
	await locals.studio.lockAfter.set(minutes);
	return new Response(null, { status: 204 });
};
