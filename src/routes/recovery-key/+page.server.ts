import { error, fail, redirect } from "@sveltejs/kit";
import { AccessError } from "#lib/server/owner/errors.ts";
import { DirectoryError } from "#lib/server/storage/private-directory.ts";
import type { Actions, PageServerLoad } from "./$types";

/** Where the owner goes on after a claim. */
const next = "/settings/security?offer";

export const load: PageServerLoad = ({ locals }) => {
	if (!locals.session) error(401);
	const { recovery } = locals.door;
	if (!recovery) redirect(303, next);
	const { words, asked } = recovery;
	return { words, asked };
};

export const actions = {
	default: async ({ locals, request }) => {
		if (!locals.session) error(401);
		const form = await request.formData();
		const words = ["first", "second"].map((name) => String(form.get(name) ?? ""));
		if (locals.door.recovery)
			try {
				if (!(await locals.door.confirmRecoveryKey(locals.session.digest, words)))
					return fail(400, { message: "That does not match. Check your copy." });
			} catch (e) {
				if (e instanceof AccessError) return fail(e.status, { message: e.message });
				if (e instanceof DirectoryError) return fail(503, { message: e.message });
				throw e;
			}
		redirect(303, next);
	},
} satisfies Actions;
