import { expect } from "@playwright/test";
import { fixtureKeys } from "../fixtures/driver";
import { openFile, test } from "./studio-test";

test("Generate again sends the selected request once while Edit draft only fills the studio", async ({
	page,
	studio,
	outside,
}) => {
	await page.goto(`${studio.origin}/settings/providers`);
	await page.getByLabel("API key").fill(fixtureKeys.valid);
	await page.getByRole("button", { name: "Connect" }).click();
	await expect(page.getByText("Connected", { exact: true })).toBeVisible();

	await page.goto(`${studio.origin}/image`);
	await page.getByRole("combobox", { name: "Model" }).fill("sketch");
	await page.getByRole("option", { name: "Sketch 1" }).click();
	const prompt = page.getByLabel("Prompt", { exact: true });
	await prompt.fill("My next draft");
	await page.getByRole("button", { name: "More jobs" }).click();
	const again = page.getByRole("button", { name: /Generate again.*4 credits/ });
	await again.click();
	await expect.poll(() => outside.submissions.length).toBe(1);
	expect(outside.submissions[0]?.input).toEqual({ prompt: "Tide over black sand", n: 2 });
	await expect(prompt).toHaveValue("My next draft");
	await expect(page.getByLabel("Jobs per Send")).toHaveValue("2");
	await expect(page.getByRole("link", { name: "Open new job" })).toBeVisible();

	await openFile(page, studio, "Tide loop.webm");
	await expect(again).toBeVisible();
	await page.getByRole("button", { name: "Edit draft" }).click();
	await expect(prompt).toHaveValue("Tide over black sand");
	await expect(page.getByLabel("Jobs per Send")).toHaveValue("1");
	await page.goto(`${studio.origin}/jobs/tide`);
	await again.click();
	await expect.poll(() => outside.submissions.length).toBe(2);
	expect(outside.submissions[1]?.input).toEqual(outside.submissions[0]?.input);
});
