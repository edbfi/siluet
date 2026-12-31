import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { fixtureKeys } from "../fixtures/driver";
import { test } from "./studio-test";

test("Home leads to a provider key first, then follows jobs until their files lead the page", async ({
	page,
	context,
	studio,
	folder,
	outside,
}) => {
	const main = page.getByRole("main");
	const recent = page.getByRole("region", { name: "Recent work" });
	const unfinished = page.getByRole("region", { name: "Unfinished jobs" });
	await page.goto(studio.origin);
	await expect(main.getByRole("link", { name: "Create an image" })).toBeVisible();
	await expect(recent.getByRole("link", { name: /^Open Tide over black sand, / })).toHaveCount(2);
	await expect(unfinished).toHaveCount(0);
	// Each file of a job opens as itself.
	for (const name of ["Tide study.webp", "Tide loop.webm"]) {
		await recent.getByRole("link", { name }).click();
		await expect(page.getByRole("button", { name: `Download ${name}` })).toBeVisible();
		await page.goBack();
	}
	await main.getByRole("link", { name: "Connect a provider" }).click();
	await page.getByLabel("API key").fill(fixtureKeys.valid);
	await page.getByRole("button", { name: "Connect" }).click();
	await expect(page.getByText("Connected", { exact: true })).toBeVisible();
	await page.goto(`${studio.origin}/settings/privacy`);
	await page.getByRole("switch", { name: "Save prompts" }).click();
	await expect(page.getByText("Saved.", { exact: true })).toBeVisible();

	outside.tasks.set("task-1", { state: "running", progress: 10 });
	await page.goto(`${studio.origin}/video`);
	const model = page.getByRole("combobox", { name: "Model" });
	await model.fill("reel");
	await page.getByRole("option", { name: "Reel 2 (Generate)" }).click();
	await page.getByLabel("Prompt", { exact: true }).fill("A harbor at dawn\nwith gulls");
	await page.getByRole("button", { name: "Send", exact: true }).click();
	await page.getByRole("link", { name: "Studio home" }).click();
	await expect(main.getByRole("link", { name: "Connect a provider" })).toHaveCount(0);
	await expect(unfinished.getByRole("link", { name: "A harbor at dawn" })).toBeVisible();
	await expect(unfinished.getByText("Running 10%")).toBeVisible();
	outside.tasks.set("task-1", { state: "running", progress: 55 });
	await expect(unfinished.getByText("Running 55%")).toBeVisible();
	outside.finish("task-1", [await readFile(join(folder, "tide.webm"))]);
	const newest = recent.getByRole("link", { name: /^Open / }).first();
	await expect(newest).toHaveAccessibleName(/^Open A harbor at dawn, /);
	await expect(unfinished).toHaveCount(0);

	// A model that goes on from a task offers the finished job by its prompt.
	await main.getByRole("link", { name: "Create a video" }).click();
	await model.fill("reel");
	await page.getByRole("option", { name: "Reel 2 (Extend)" }).click();
	const earlier = page.getByRole("combobox", { name: /^Earlier job for/ });
	await expect(earlier.getByRole("option").nth(1)).toHaveText(
		/^A harbor at dawn, Reel 2 \(Generate\), /,
	);
	await page.getByRole("link", { name: "Studio home" }).click();
	await newest.click();
	await expect(page.getByRole("heading", { level: 1, name: "A harbor at dawn" })).toBeVisible();
	await expect(page).toHaveTitle("Reel 2 (Generate) · Jobs · Siluet");

	// Prompts that are deleted in another tab leave an open Home too.
	await page.getByRole("link", { name: "Studio home" }).click();
	await expect(newest).toHaveAccessibleName(/^Open A harbor at dawn, /);
	const other = await context.newPage();
	await other.goto(`${studio.origin}/settings/privacy`);
	await other.getByRole("switch", { name: "Save prompts" }).click();
	await other.getByRole("button", { name: "Delete saved prompts" }).last().click();
	await expect(other.getByText("Saved prompts were deleted.")).toBeVisible();
	// As when the owner comes back to this tab, which then looks at once.
	await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
	await expect(main.getByText(/harbor at dawn|Tide over/)).toHaveCount(0);
	await expect(newest).toBeVisible();
});
