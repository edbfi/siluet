import { seedreamRoutes } from "../../../shared/media-catalog/registry";
import type { CheckFetch, ConnectionCheck } from "../connection-check";
import { readModelList } from "./model-list";

export function checkToapisConnection(read: CheckFetch = fetch): ConnectionCheck {
	const list = readModelList(read);
	return async (key) => {
		const result = await list(key, "image");
		if (result.outcome === "succeeded")
			return {
				outcome: "accepted",
				// Part of the credential's authenticated data. Access requires the scoped listing.
				seedream: result.models.includes(seedreamRoutes.toapis.model),
				models: result.models,
			};
		return { outcome: result.outcome === "rejected" ? "rejected" : "unavailable" };
	};
}
