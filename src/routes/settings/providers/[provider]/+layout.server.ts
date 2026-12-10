import { error } from "@sveltejs/kit";
import { providerIds } from "#lib/shared/providers/connections.ts";
import type { LayoutServerLoad } from "./$types";

export const load: LayoutServerLoad = ({ params }) => {
	const provider = providerIds.find((id) => id === params.provider);
	if (!provider) error(404, "Not Found");
	return { provider };
};
