import { rm } from "node:fs/promises";
import { expect } from "@playwright/test";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { startStudio } from "./built-studio";
import { test } from "./studio-test";

test("a fresh studio is healthy and resumes its owner after reload", async ({ page }) => {
	const directory = await createOwnerDirectory();
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		studio = await startStudio(directory);
		const { origin, token } = studio;
		const health = await page.request.get(new URL("/healthz", origin).href);
		expect(health.status()).toBe(200);
		expect(await health.json()).toEqual({ status: "ok" });

		await page.goto(origin.href);
		await expect(page).toHaveURL(new URL("/setup", origin).href);
		await expect.poll(token).not.toBe("");
		await page.getByLabel("Claim token").fill(token());
		await page.getByLabel("Username", { exact: true }).fill("studio-owner");
		await page.getByLabel("Password", { exact: true }).fill(crypto.randomUUID());
		await page.getByRole("button", { name: "Claim studio" }).press("Enter");
		await page.getByRole("link", { name: "Skip for now" }).click();
		await page.getByRole("button", { name: "Continue to studio" }).click();
		await expect(page).toHaveTitle("Studio home · Siluet");

		await page.reload();
		await expect(page.getByRole("heading", { name: "Studio home" })).toBeVisible();
		await expect(page.getByText("studio-owner", { exact: true })).toBeVisible();
	} finally {
		await studio?.stop();
		await rm(directory, { recursive: true, force: true });
	}
});
