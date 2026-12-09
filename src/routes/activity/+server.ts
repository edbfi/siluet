import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";

/**
 * This installation's active work. The hook admits it with a read-only session read, so a poll
 * never keeps an idle session alive, and sets its `private, no-store` caching. Nothing here writes.
 */
export const GET: RequestHandler = async ({ locals }) => json(await locals.studio.activity.read());
