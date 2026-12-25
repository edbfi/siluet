import { error } from "@sveltejs/kit";
import { jobsKey } from "#lib/jobs/live.svelte.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = ({ locals, url, depends }) => {
	depends(jobsKey);
	return locals.studio.gallery.list(url.searchParams.get("after") ?? undefined);
};

export const actions = {
	remove: async ({ locals, request }) => {
		const id = (await request.formData()).get("id");
		if (typeof id !== "string") error(400, "Name the file to remove.");
		await locals.studio.gallery.remove(id);
	},
} satisfies Actions;
