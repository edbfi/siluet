import { error } from "@sveltejs/kit";
import { disconnectedText, listingCaveat } from "#lib/shared/providers/inventory.ts";
import type { PageServerLoad } from "./$types";

/** ToAPIs › Models: the inventory sections, which describe a connected key only. */
export const load: PageServerLoad = async ({ locals, params, parent }) => {
	if (params.provider !== "toapis") error(404, "Not Found");
	const { providers } = await parent();
	const connected = providers.some(({ id, state }) => id === "toapis" && state === "connected");
	return {
		copy: { listing: listingCaveat, disconnected: disconnectedText },
		inventory: connected
			? {
					image: await locals.studio.inventorySection("image"),
					video: await locals.studio.inventorySection("video"),
				}
			: null,
	};
};
