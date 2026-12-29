import { fail, redirect } from "@sveltejs/kit";
import type { Actions, PageServerLoad } from "./$types";

function studioPath(path: unknown) {
	return path === "/image" || path === "/video" ? path : null;
}

export const load: PageServerLoad = async ({ locals, url }) => ({
	config: await locals.studio.enhancer.read(),
	source: studioPath(url.searchParams.get("return")),
});

function revision(form: FormData) {
	const value = form.get("revision");
	return typeof value === "string" && /^\d+$/.test(value) ? Number(value) : -1;
}

export const actions = {
	save: async ({ locals, request }) => {
		const form = await request.formData();
		const base = form.get("base");
		const model = form.get("model");
		const key = form.get("key");
		if (typeof base !== "string" || typeof model !== "string" || typeof key !== "string")
			return fail(400, { message: "Enter the base URL, model ID and key." });
		const message = await locals.studio.enhancer.save({
			base,
			model,
			key,
			revision: revision(form),
			early: form.get("early") === "on",
		});
		if (message) return fail(400, { message });
		const back = studioPath(form.get("return"));
		if (back) redirect(303, `${back}?enhancer`);
		return { message: "Saved." };
	},
	disconnect: async ({ locals, request }) => {
		const message = await locals.studio.enhancer.disconnect(revision(await request.formData()));
		return message ? fail(400, { message }) : { message: "Text model disconnected." };
	},
} satisfies Actions;
