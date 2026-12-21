import { exportPairMedia } from "#lib/server/services/gallery/export-route.ts";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = exportPairMedia;
