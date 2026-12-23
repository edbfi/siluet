import { expect, type Page } from "@playwright/test";

/** A single Queue leaves the draft open. Follow its receipt to the exact job. */
export async function viewQueuedJob(page: Page, id?: string) {
	const receipt = page.getByRole("link", { name: "View job", exact: true });
	await expect(receipt).toHaveAttribute(
		"href",
		id ? `/jobs/${encodeURIComponent(id)}` : /^\/jobs\/[^/?#]+$/,
	);
	const href = await receipt.getAttribute("href");
	if (!href) throw new Error("Missing queued job link.");
	// Activity can expand above the receipt during a Firefox or WebKit pointer click.
	const browser = page.context().browser()?.browserType().name();
	if (process.platform === "linux" && (browser === "webkit" || browser === "firefox")) {
		await expect(receipt).toBeVisible();
		await receipt.press("Enter");
	} else await receipt.click();
	await expect(page).toHaveURL(new URL(href, page.url()).href);
}
