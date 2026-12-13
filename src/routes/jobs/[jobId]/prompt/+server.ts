import { promptResponse } from "../../prompt.server";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = ({ locals, params }) =>
	promptResponse(locals.studio, params.jobId);
