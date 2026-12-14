import { expect, type Page } from "@playwright/test";
import { ownerRequest } from "./owner-session";

/** The built studio changes ports on restart. Keep the browser on its current origin. */
export async function restrictToStudio(page: Page, origin: () => string) {
	const outbound: string[] = [];
	await page.route(/^https?:/, (route) => {
		const url = new URL(route.request().url());
		if (url.origin === origin()) return route.fallback();
		outbound.push(url.hostname);
		return route.abort();
	});
	return outbound;
}

export async function removeFixtureKey(page: Page, origin: string) {
	const client = ownerRequest(page);
	const removed = await client.post(`${origin}/settings/providers/poyo?/remove`, {
		headers: { origin, "x-sveltekit-action": "true" },
		form: { provider: "poyo" },
	});
	expect((await removed.json()).type).toBe("success");
	client.reset();
	await page.goto("about:blank");
}
