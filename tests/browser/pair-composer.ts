import { expect, type Page } from "@playwright/test";
import { providerFixtureKeys } from "../fixtures/provider-connections";
import { connectProvider } from "./owner-session";

export const prompt = "Grass in the wind";
export const key = providerFixtureKeys.restricted;

export async function composePair(page: Page, origin: string) {
	await connectProvider(page, origin, "toapis", key);
	await page.goto(`${origin}/settings/providers/toapis/models`);
	const checking = page.waitForResponse("**/providers/inventory");
	await page.getByRole("button", { name: "Check again: video models" }).click();
	expect((await checking).ok()).toBe(true);
	await page.goto(`${origin}/video`);
	await page.getByLabel("Video model and provider").selectOption("toapis:happywan");
	await page.getByRole("radio", { name: "Text to video", exact: true }).check();
	const frame = page.getByRole("checkbox", { name: "Save last frame as JPEG", exact: true });
	await expect(frame).not.toBeChecked();
	await frame.check();
	await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
	const panel = page.getByRole("region", { name: "Review", exact: true });
	const button = page.getByRole("button", { name: "Queue 1 request" });
	const total = panel.getByRole("checkbox", { name: "I accept the unknown total charge." });
	const save = panel.getByRole("checkbox", {
		name: /risk of a charge even if either file is missing/,
	});
	const reviewButton = page.getByRole("button", { name: "Review request" });
	return { frame, panel, reviewButton, button, total, save };
}
