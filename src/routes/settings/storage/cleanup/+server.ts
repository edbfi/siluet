import { error } from "@sveltejs/kit";
import { isObject } from "#lib/core/json.ts";
import { maxRetentionDays, retentionKinds } from "#lib/core/retention.ts";
import { refuse } from "#lib/server/refused.ts";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = async ({ locals, request }) => {
	const body: unknown = await request.json().catch(() => null);
	if (!isObject(body)) error(400, "Choose a cleanup rule.");
	const { action, days, expected } = body;
	const kind = retentionKinds.find((key) => key === body.kind);
	if (!kind) error(400, "Choose what to clean up.");
	const retention = locals.studio.retention;
	try {
		if (action === "configure" && days === null && kind !== "events") {
			await retention.configure(kind, null);
		} else {
			if (
				typeof days !== "number" ||
				!Number.isInteger(days) ||
				days < 0 ||
				days > maxRetentionDays ||
				(action === "configure" && !days)
			)
				error(400, "Choose how long to keep these items.");
			if (action === "preview")
				return Response.json(await retention.preview(kind, days, body.includeDrafts === true));
			if (!isObject(expected)) error(400, "Review the cleanup first.");
			const { count, bytes, repeats, revision } = expected;
			if (
				typeof count !== "number" ||
				typeof bytes !== "number" ||
				typeof repeats !== "number" ||
				typeof revision !== "string"
			)
				error(400, "Review the cleanup first.");
			if (action !== "configure" && action !== "clean") error(400, "Choose a cleanup rule.");
			await retention[action](kind, days, {
				count,
				bytes,
				repeats,
				revision,
				includeDrafts: expected.includeDrafts === true,
			});
			locals.studio.wake();
		}
		return new Response(null, { status: 204 });
	} catch (reason) {
		return refuse(reason);
	}
};
