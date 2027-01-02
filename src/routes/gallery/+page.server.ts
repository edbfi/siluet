import { error } from "@sveltejs/kit";
import { jobsKey } from "#lib/core/contract.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, depends }) => {
	depends(jobsKey);
	const { gallery, drivers } = locals.studio;
	return { ...(await gallery.list()), providers: drivers.map(({ id, name }) => ({ id, name })) };
};

export const actions = {
	remove: async ({ locals, request }) => {
		const id = (await request.formData()).get("id");
		if (typeof id !== "string") error(400, "Name the file to remove.");
		await locals.studio.gallery.remove(id);
	},
} satisfies Actions;
