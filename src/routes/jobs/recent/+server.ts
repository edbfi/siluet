import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";

/** The newest jobs, for the studios. */
export const GET: RequestHandler = async ({ locals }) =>
	json((await locals.studio.jobs.list()).items);
