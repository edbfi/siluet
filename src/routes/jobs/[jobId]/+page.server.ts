import { error, fail } from "@sveltejs/kit";
import { bearerOf } from "#lib/server/http/admission.ts";
import { actions as shared } from "../actions.server";
import { loadJobs } from "../history.server";
import type { Actions } from "./$types";

export const load = loadJobs;

export const actions = {
	...shared,
	async retryPair({ request, locals, params }) {
		const digest = locals.session?.digest;
		const bearer = bearerOf(request);
		if (!digest || !bearer) error(401, "Sign in again.");
		const form = await request.formData();
		const id = form.get("id"),
			position = form.get("position"),
			signature = form.get("signature");
		if (
			[...form].length !== (position === null ? 2 : 3) ||
			!id ||
			id !== params.jobId ||
			(position !== null && position !== "1" && position !== "2") ||
			typeof signature !== "string" ||
			!/^[a-f0-9]{64}$/.test(signature)
		)
			error(400, "Invalid download request.");
		const { retryPair } = locals.studio;
		try {
			if (
				await retryPair?.(
					position === null
						? { id, digest, signature }
						: { id, position: position === "1" ? 1 : 2, digest, signature },
					request.signal,
					bearer,
				)
			)
				return { id, message: "Checked the existing task. See the latest file status." };
		} catch {
			return fail(503, {
				id,
				message: "Could not confirm the download. Reload Jobs to check its status.",
			});
		}
		return fail(409, {
			id,
			message: "This download request has expired. Check the latest file status.",
		});
	},
} satisfies Actions;
