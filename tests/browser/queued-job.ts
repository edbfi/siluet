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
	// Activity can expand above the receipt during a WebKit pointer click.
	if (process.platform === "linux" && page.context().browser()?.browserType().name() === "webkit")
		await receipt.press("Enter");
	else await receipt.click();
	await expect(page).toHaveURL(new URL(href, page.url()).href);
}
