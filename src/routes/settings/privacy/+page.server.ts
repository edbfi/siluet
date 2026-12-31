import { error } from "@sveltejs/kit";
import { isPreference } from "#lib/server/preferences.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, url }) => ({
	preferences: await locals.studio.preferences.read(),
	savedPrompts: await locals.studio.savedPrompts(),
	offer: url.searchParams.has("offer"),
});

export const actions = {
	default: async ({ locals, request }) => {
		const form = await request.formData();
		const name = form.get("name");
		if (!isPreference(name)) error(400, "This setting is not available.");
		await locals.studio.preferences.set(name, form.get("value") === "on");
	},
} satisfies Actions;
