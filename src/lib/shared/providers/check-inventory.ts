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
		const response = await fetch("/providers/inventory", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ scope }),
		});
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
