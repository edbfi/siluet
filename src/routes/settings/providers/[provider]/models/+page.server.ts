import { error } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";

/** ToAPIs › Models: the inventory sections, which describe a connected key only. */
export const load: PageServerLoad = async ({ locals, params, parent }) => {
	if (params.provider !== "toapis") error(404, "Not Found");
	const { providers } = await parent();
	const connected = providers.some(({ id, state }) => id === "toapis" && state === "connected");
	return {
		inventory: connected
			? {
					image: await locals.studio.inventorySection("image"),
					video: await locals.studio.inventorySection("video"),
				}
			: null,
	};
};
