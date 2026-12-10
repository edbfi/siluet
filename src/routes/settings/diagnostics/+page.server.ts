import { fail } from "@sveltejs/kit";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals }) => {
	const { diagnostics } = locals.studio;
	await diagnostics.ready;
	return { state: diagnostics.state(), canClear: diagnostics.canClear() };
};

export const actions = {
	clear: async ({ locals }) => {
		const { diagnostics } = locals.studio;
		await diagnostics.ready;
		if (!diagnostics.canClear())
			return fail(409, {
				message: "Diagnostics are unavailable for this run, so nothing was cleared.",
			});
		if (!(await diagnostics.clear()))
			return fail(503, {
				message: "Siluet could not clear diagnostics. They are unavailable until Siluet restarts.",
			});
		return { message: "Diagnostics cleared." };
	},
} satisfies Actions;
