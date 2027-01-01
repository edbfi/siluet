import { join } from "node:path";
import { expect } from "@playwright/test";
import { addFile, withStorage } from "./first-studio";
import { enterStudio, reopen, test, tileName } from "./studio-test";

test("Gallery searches privately, restores a filtered clip from its job and drops deleted prompts", async ({
	page,
	studio,
	context,
}) => {
	await page.goto(`${studio.origin}/gallery`);
	await page.getByRole("button", { name: "Filters" }).click();
	const form = page.getByRole("form", { name: "Filter Gallery" });
	await form.getByLabel("Model").fill("sket");
	await form.getByLabel("Provider").selectOption("fixture");
	await form.getByLabel("Media type").selectOption("video");
	await form.getByLabel("From").fill("2000-01-01");
	await form.getByLabel("To").fill("2099-12-31");
	const query = "BLACK sand";
	const prompt = form.getByLabel("Search saved prompts");
	await prompt.fill(query);
	const addresses: string[] = [];
	page.on("request", (request) => addresses.push(request.url()));
	await form.getByRole("button", { name: "Search", exact: true }).click();
	await expect(page.getByText("Checked 1 saved prompt. Found 1.")).toBeVisible();
	await expect(page.getByRole("button", { name: tileName("Tide study.webp") })).toHaveCount(0);
	const tile = page.getByRole("button", { name: tileName("Tide loop.webm") });
	await tile.click();
	await page.getByRole("link", { name: "Open its job" }).click();
	await expect(page).toHaveURL(`${studio.origin}/jobs/tide?file=tide.webm`);
	await page.goBack();
	await expect(
		page.getByRole("dialog").getByLabel("Tide loop.webm", { exact: true }),
	).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(tile).toBeFocused();
	await expect(prompt).toHaveValue(query);
	await expect(page).toHaveURL(`${studio.origin}/gallery`);
	expect(
		await page.evaluate(() =>
			JSON.stringify([history.state, localStorage, sessionStorage, document.title]),
		),
	).not.toContain(query);
	expect(addresses.some((url) => decodeURIComponent(url).includes(query))).toBe(false);

	const other = await context.newPage();
	await other.goto(`${studio.origin}/settings/privacy`);
	await other.getByRole("switch", { name: "Save prompts" }).click();
	await other
		.getByRole("alertdialog")
		.getByRole("button", { name: "Delete saved prompts" })
		.click();
	await expect(other.getByText("Saved prompts were deleted.")).toBeVisible();
	await other.close();
	await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
	await expect(prompt).toHaveValue("");
	await expect(tile).toHaveAccessibleName("Open Tide loop.webm");
	await expect(form.getByLabel("Media type")).toHaveValue("video");
	await expect(page.getByRole("button", { name: tileName("Tide study.webp") })).toHaveCount(0);
});

test("Jobs can cancel a scan, filter by status and clear the search on a phone @routes", async ({
	page,
	studio,
}) => {
	await page.setViewportSize({ width: 360, height: 740 });
	await page.goto(`${studio.origin}/jobs`);
	await page.getByRole("button", { name: "Filters" }).click();
	const form = page.getByRole("form", { name: "Filter jobs" });
	const prompt = form.getByLabel("Search saved prompts");
	const search = form.getByRole("button", { name: "Search", exact: true });
	const answer = Promise.withResolvers<void>();
	await page.route("**/library", async (route) => {
		if (route.request().postDataJSON()?.filters?.prompt !== "cancel me") return route.fallback();
		await answer.promise;
		await route.fulfill({ json: { items: [], scanned: 84 } }).catch(() => {});
	});
	await prompt.fill("cancel me");
	const started = page.waitForRequest(
		(request) =>
			request.url().endsWith("/library") && request.postDataJSON()?.filters?.prompt === "cancel me",
	);
	await search.click();
	await started;
	const failed = page.waitForEvent("requestfailed", (request) =>
		request.url().endsWith("/library"),
	);
	await page.getByRole("button", { name: "Cancel search" }).click();
	await failed;
	await prompt.fill("tide");
	await form.getByLabel("Status").selectOption("done");
	await search.click();
	await expect(page.getByText("Checked 1 saved prompt. Found 1.")).toBeVisible();
	answer.resolve();
	const job = page.getByRole("link", { name: /^Open job, Tide/ });
	await expect(job).toBeVisible();
	await form.getByLabel("Status").selectOption("failed");
	await search.click();
	await expect(page.getByText("No jobs match. Try fewer filters.")).toBeVisible();
	await form.getByRole("button", { name: "Clear filters" }).click();
	await expect(job).toBeVisible();
	await expect(prompt).toHaveValue("");
	await expect(form.getByLabel("Status")).toHaveValue("");
	expect(
		await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
	).toBeLessThanOrEqual(0);
});

test("Gallery keeps a bounded grid and compares two images across three pages", async ({
	page,
	context,
	folder,
	start,
}) => {
	await withStorage(join(folder, "data"), async (storage) => {
		// Inert SVG files leave only the two images at opposite ends to decode.
		const at = Date.now() + 1000;
		for (let index = 0; index < 120; index++) {
			const picture = index === 119;
			await addFile(
				storage,
				join(folder, picture ? "tide.webp" : "tide.svg"),
				{
					id: `other-${index}`,
					name: picture ? "High tide.webp" : `Line ${index}.svg`,
					type: picture ? "image/webp" : "image/svg+xml",
				},
				at + index,
			);
		}
	});
	const studio = await start();
	await enterStudio(page, studio);
	await page.goto(`${studio.origin}/gallery`);
	const size = page.getByRole("slider", { name: "Thumbnail size" });
	await size.press("Home");
	await page.getByRole("button", { name: "Select", exact: true }).click();
	await page.getByRole("button", { name: "Select High tide.webp" }).click();
	const more = page.getByRole("button", { name: "Load more" });
	await more.click();
	await expect(page.locator("[data-library-item]")).toHaveCount(120);
	await more.click();
	await expect(page.locator("[data-library-item]")).toHaveCount(63);
	await expect(page.getByRole("button", { name: "Select High tide.webp" })).toHaveCount(0);
	const original = page.getByRole("button", { name: /^Select .*Tide study.webp$/ });
	await expect(original).toBeFocused();
	await original.press("Space");
	await page.getByRole("button", { name: "Compare", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "Compare images" });
	await expect(dialog.getByRole("slider", { name: "Compare results" })).toBeVisible();
	await dialog.getByRole("button", { name: "Swap images" }).click();
	await expect(dialog.getByRole("paragraph")).toHaveText("Tide study.webp / High tide.webp");
	await dialog.getByRole("button", { name: "Side by side" }).click();
	await expect(dialog.getByRole("slider")).toHaveCount(0);
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await page.getByRole("button", { name: "Newer files" }).click();
	await expect(page.getByRole("button", { name: "Select High tide.webp" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	// The second image is off this page when another tab removes it.
	await page.getByRole("button", { name: "Compare", exact: true }).click();
	await expect(dialog).toBeVisible();
	const other = await context.newPage();
	await other.goto(`${studio.origin}/gallery?file=tide.webp`);
	await other.getByRole("dialog").getByRole("button", { name: "Remove", exact: true }).click();
	await other.getByRole("alertdialog").getByRole("button", { name: "Remove", exact: true }).click();
	await expect(other.getByRole("alertdialog")).toHaveCount(0);
	await other.close();
	await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
	await expect(dialog).toHaveCount(0);
	await expect(
		page.getByRole("region", { name: "Selected files" }).getByRole("alert"),
	).toContainText("no longer in Gallery");
	await page.getByRole("button", { name: "Cancel", exact: true }).click();
	await more.click();
	const clip = page.getByRole("button", { name: tileName("Tide loop.webm") });
	await clip.click();
	await page.getByRole("link", { name: "Open its job" }).click();
	await expect(page).toHaveURL(`${studio.origin}/jobs/tide?file=tide.webm`);
	await page.goBack();
	await expect(
		page.getByRole("dialog").getByLabel("Tide loop.webm", { exact: true }),
	).toBeVisible();
	await page.goBack();
	await expect(size).toHaveValue("7");
	await expect(clip).toBeFocused();
	await expect(clip).toBeInViewport();
	await expect(page.locator("[data-library-item]")).toHaveCount(62);
	await page.goto(`${studio.origin}/gallery?file=tide.svg`);
	await expect(page.getByRole("dialog").getByText("Tide lines.svg", { exact: true })).toBeVisible();
	await page.goto(`${studio.origin}/gallery?file=missing`);
	await expect(page.getByText("This file is no longer in Gallery.")).toBeVisible();
});

test("locking forgets the current selection and a previous page's private search", async ({
	page,
	studio,
	outside,
}) => {
	await page.goto(`${studio.origin}/jobs`);
	await page.getByRole("button", { name: "Filters" }).click();
	const prompt = page.getByLabel("Search saved prompts");
	await prompt.fill("black sand");
	await prompt.press("Enter");
	await expect(page.getByText("Checked 1 saved prompt. Found 1.")).toBeVisible();
	await page.getByRole("link", { name: "Gallery", exact: true }).click();
	await page.getByRole("button", { name: "Select", exact: true }).click();
	await Promise.all([
		page.waitForResponse(`${studio.origin}/owner/session`),
		page.getByRole("button", { name: "Select all", exact: true }).click(),
	]);
	const locked = studio.locked();
	outside.clock.ahead += 60 * 60_000;
	await locked;
	await reopen(page);
	await expect(page.getByRole("button", { name: "Select", exact: true })).toBeVisible();
	await page.goBack();
	await expect(page).toHaveURL(`${studio.origin}/jobs`);
	await page.getByRole("button", { name: "Filters", exact: true }).click();
	await expect(prompt).toHaveValue("");
});
