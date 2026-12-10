import { redirect } from "@sveltejs/kit";
import { providerIds } from "#lib/shared/providers/connections.ts";
import type { PageServerLoad } from "./$types";

/** Opens the requested provider, else the first connected one, else Poyo.ai. */
export const load: PageServerLoad = async ({ parent, url }) => {
	const { providers } = await parent();
	const id =
		providerIds.find((known) => known === url.searchParams.get("provider")) ??
		providers.find(({ state }) => state === "connected")?.id ??
		providerIds[0];
	redirect(307, `/settings/providers/${id}`);
};
