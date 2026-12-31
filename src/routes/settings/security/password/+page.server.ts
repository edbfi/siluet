import { error } from "@sveltejs/kit";
import { refusal } from "#lib/server/owner/action.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.session) error(401);
	const { access } = locals.studio;
	const { enabled } = await access.security.status(locals.session.digest);
	return { enabled, username: await access.username() };
};

export const actions = {
	default: async ({ locals, request }) => {
		if (!locals.session) error(401);
		const form = await request.formData();
		const field = (name: string) => String(form.get(name) ?? "");
		try {
			await locals.door.changePassword(locals.session.digest, {
				password: field("password"),
				code: field("code"),
				next: field("new-password"),
			});
		} catch (error) {
			return refusal(error);
		}
		return { isDone: true };
	},
} satisfies Actions;
