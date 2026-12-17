import type { RequestHandler } from "@sveltejs/kit";
import { json } from "@sveltejs/kit";
import { bearerOf } from "#lib/server/http/admission.ts";
import { isRecord } from "#lib/server/providers/connection-check.ts";
import { AccessError } from "#lib/server/services/owner/access-error.ts";

const refuse = (status: number) => new Response(null, { status });

// The hook checks Host and Origin, admits the bearer and sets private, no-store.
export const linkRequest =
	(watch = false): RequestHandler =>
	async ({ request, locals, url }) => {
		const bearer = bearerOf(request);
		if (!locals.session || !bearer) return refuse(401);
		if (
			request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json"
		)
			return refuse(415);
		const body: unknown = await request.json().catch(() => null);
		if (url.search || !isRecord(body) || Object.keys(body).length !== 3) return refuse(400);
		const { id, position, role } = body;
		if (
			typeof id !== "string" ||
			!/^[\w-]{1,128}$/.test(id) ||
			typeof position !== "number" ||
			!Number.isInteger(position) ||
			position < 1 ||
			position > 100 ||
			(role !== "primary" && role !== "alternate")
		)
			return refuse(400);

		try {
			const selection: { id: string; position: number; role: "primary" | "alternate" } = {
				id,
				position,
				role,
			};
			if (watch)
				return (
					(await locals.studio.watchResultLink(
						locals.session.digest,
						bearer,
						selection,
						request.signal,
					)) ?? refuse(404)
				);
			const link = await locals.studio.discloseResultLink(locals.session.digest, bearer, selection);
			if (!link || Date.now() >= link.deadline) return refuse(404);
			return json(link);
		} catch (error) {
			return refuse(error instanceof AccessError && error.reason === "stale-proof" ? 401 : 503);
		}
	};
