import { error } from "@sveltejs/kit";
import { providerIds } from "#lib/shared/providers/connections.ts";
import type { LayoutServerLoad } from "./$types";

const descriptions = {
	poyo: "Connect Poyo.ai for Z-Image. Seedream 5.5 is available through either provider.",
	toapis: "Image and video models, including Seedream 5.5 and Seedance 2.5.",
};

export const load: LayoutServerLoad = ({ params }) => {
	const provider = providerIds.find((id) => id === params.provider);
	if (!provider) error(404, "Not Found");
	return { provider, description: descriptions[provider] };
};
