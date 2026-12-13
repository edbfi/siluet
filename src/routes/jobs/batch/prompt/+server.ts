import { promptResponse } from "../../prompt.server";
import type { RequestHandler } from "./$types";

// This literal prompt path would otherwise open /jobs/batch/[batchId] as a public shell.
export const GET: RequestHandler = ({ locals }) => promptResponse(locals.studio, "batch");
