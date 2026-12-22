import { postJson } from "../post-json";
import type { InventoryScope } from "./inventory";

export const checkFailed = {
	refreshed: false,
	recorded: false,
	ok: false,
	message: "The model check is unavailable. Try again.",
};

/** Ask Siluet to read the ToAPIs model list again. A refreshed snapshot needs a new Review. */
export async function checkInventory(scope: InventoryScope): Promise<typeof checkFailed> {
	try {
		const response = await postJson("/providers/inventory", { scope });
		const answer = await response.json();
		const recorded = answer?.outcome === "recorded";
		return {
			recorded,
			refreshed: recorded || answer?.outcome === "superseded",
			ok: answer?.ok === true,
			message: typeof answer?.message === "string" ? answer.message : checkFailed.message,
		};
	} catch {
		return checkFailed;
	}
}
