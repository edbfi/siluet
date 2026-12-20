import { fail, redirect } from "@sveltejs/kit";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, params }) => ({
	// Once a set's links expire, Download again cannot bring it back.
	linksExpired: await locals.studio.autoSave.linksExpired(params.jobId),
});

export const actions = {
	default: async ({ locals, request, params }) => {
		if ((await request.formData()).get("confirm") !== "remove")
			return fail(400, { message: "Confirm removal of this item." });
		try {
			if (!(await locals.studio.gallery.remove(params.jobId)))
				return fail(409, {
					message: "This item can’t be removed here.",
				});
		} catch {
			return fail(503, {
				message: "Removal could not finish. Check the installation directory and restart Siluet.",
			});
		}
		redirect(303, "/gallery");
	},
} satisfies Actions;
