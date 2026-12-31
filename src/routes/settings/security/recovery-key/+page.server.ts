import { error, redirect } from "@sveltejs/kit";
import { confirmWords, refusal } from "#lib/server/owner/action.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.session) error(401);
	const { digest } = locals.session;
	const { access } = locals.studio;
	const step = locals.door.recoveryStep(digest);
	return {
		enabled: (await access.security.status(digest)).enabled,
		username: await access.username(),
		step: step && { words: step.words, asked: step.asked },
	};
};

export const actions = {
	start: async ({ locals, request }) => {
		if (!locals.session) error(401);
		const form = await request.formData();
		const field = (name: string) => String(form.get(name) ?? "");
		try {
			await locals.door.renewRecoveryKey(locals.session.digest, {
				password: field("password"),
				code: field("code"),
			});
		} catch (error) {
			return refusal(error);
		}
	},
	confirm: async ({ locals, request }) => {
		if (!locals.session) error(401);
		const { door, session } = locals;
		return (await confirmWords(door, session.digest, await request.formData())) ?? { isDone: true };
	},
	cancel: async ({ locals }) => {
		if (!locals.session) error(401);
		try {
			await locals.door.keepRecoveryKey(locals.session.digest);
		} catch (error) {
			return refusal(error);
		}
		redirect(303, "/settings/security");
	},
} satisfies Actions;
