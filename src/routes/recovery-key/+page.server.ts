import { error, redirect } from "@sveltejs/kit";
import { confirmWords } from "#lib/server/owner/action.ts";
import type { Actions, PageServerLoad } from "./$types";

/** Where the owner goes on after a claim. */
const next = "/settings/security?offer";

export const load: PageServerLoad = ({ locals }) => {
	if (!locals.session) error(401);
	const { door, session } = locals;
	const step = door.recovery && door.recoveryStep(session.digest);
	if (!step) redirect(303, next);
	const { words, asked } = step;
	return { words, asked };
};

export const actions = {
	default: async ({ locals, request }) => {
		if (!locals.session) error(401);
		if (locals.door.recovery) {
			const refused = await confirmWords(
				locals.door,
				locals.session.digest,
				await request.formData(),
			);
			if (refused) return refused;
		}
		redirect(303, next);
	},
} satisfies Actions;
