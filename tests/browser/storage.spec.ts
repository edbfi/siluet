import { expect } from "@playwright/test";
import { test } from "./studio-test";

test("storage reviews deletion separately from a recurring rule and keeps the job", async ({
	page,
	studio,
}) => {
	await page.goto(`${studio.origin}/settings/privacy`);
	const save = page.getByRole("switch", { name: "Save inputs" });
	await expect(save).not.toBeChecked();
	await save.click();
	await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
	await page.reload();
	await expect(save).toBeChecked();
	await page
		.getByRole("navigation", { name: "Settings" })
		.getByRole("link", { name: "Storage" })
		.click();
	const images = page.getByRole("region", { name: "Generated images" });
	const rule = images.getByRole("button", { name: /Retention for/ });
	const confirm = page.getByRole("alertdialog");
	await expect(rule).toContainText("Manual only");
	await rule.click();
	await images.getByLabel("Keep for", { exact: true }).selectOption("custom");
	await images.getByRole("spinbutton").fill("45");
	await images.getByRole("button", { name: "Review" }).click();
	await expect(confirm).toContainText("45 days");
	await confirm.getByRole("button", { name: "Save rule" }).click();
	await expect(rule).toContainText("45 days");
	await page.setViewportSize({ width: 390, height: 844 });
	await images.getByRole("button", { name: "Clean now" }).click();
	await images.getByLabel("Remove", { exact: true }).selectOption("0");
	const review = images.getByRole("button", { name: "Review" });
	await review.click();
	await expect(confirm).toContainText("1 item is eligible");
	await confirm.getByRole("button", { name: "Cancel" }).click();
	await review.click();
	await confirm.getByRole("button", { name: "Delete items" }).click();
	await expect(images.getByText("Cleanup complete.")).toBeVisible();
	await expect(images).toContainText("0 items");
	await expect(rule).toContainText("45 days");
	await page.goto(`${studio.origin}/jobs/tide`);
	await expect(page.getByRole("heading", { name: "Tide over black sand" })).toBeVisible();
	await expect(page.getByRole("button", { name: "Download Tide loop.webm" })).toBeVisible();
	await expect(page.getByText("Tide study.webp")).toHaveCount(0);
});
