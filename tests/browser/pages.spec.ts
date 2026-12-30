import { expect } from "@playwright/test";
import { fixtureKeys } from "../fixtures/driver";
import { test } from "./studio-test";

test("every page opens under the studio's own policy, and none can be framed", async ({
	page,
	studio,
	browserName,
	cspViolations,
}) => {
	const pages: [string, string][] = [
		["/", "Studio home"],
		["/image", "Image Studio"],
		["/video", "Video Studio"],
		["/jobs", "Jobs"],
		["/gallery", "Gallery"],
		["/settings/providers", "Settings"],
		["/settings/enhancer", "Settings"],
		["/settings/privacy", "Settings"],
		["/settings/security", "Settings"],
		["/settings/appearance", "Settings"],
		["/settings/diagnostics", "Settings"],
	];
	for (const [path, heading] of pages) {
		const response = await page.goto(studio.origin + path);
		const headers = response?.headers() ?? {};
		expect(headers).toMatchObject({
			"cache-control": "no-store",
			"cross-origin-opener-policy": "same-origin",
			"referrer-policy": "same-origin",
			"x-content-type-options": "nosniff",
			"x-frame-options": "DENY",
		});
		const policy = headers["content-security-policy"];
		for (const rule of ["default-src 'self'", "object-src 'none'", "frame-ancestors 'none'"])
			expect(policy).toContain(rule);
		expect(policy).toMatch(/script-src 'self' 'nonce-/);
		expect(policy).not.toMatch(/(script|style)-src [^;]*unsafe/);
		await expect(page.getByRole("heading", { name: heading, level: 1 })).toBeVisible();
	}
	await page.goto(`${studio.origin}/missing`);
	await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();
	if (browserName === "chromium") {
		await page.setContent(`<iframe src="${studio.origin}/gallery"></iframe>`);
		// The one violation this journey expects.
		await expect.poll(() => cspViolations.length).toBe(1);
		expect(cspViolations.splice(0)[0]).toContain("frame-ancestors");
	}
});

test("a provider key is checked, kept, checked again and removed", async ({
	page,
	studio,
	outside,
}) => {
	await page.goto(`${studio.origin}/settings/providers`);
	const provider = page.getByRole("region", { name: "Fixture Provider" });
	const key = provider.getByLabel("API key");
	await expect(provider.getByText("Not connected")).toBeVisible();
	await key.fill("wrong-key");
	await provider.getByRole("button", { name: "Connect" }).click();
	await expect(provider.getByRole("alert")).toHaveText(
		"Key not accepted: The key [withheld] has expired.",
	);
	await expect(key).toHaveValue("");
	await key.fill(fixtureKeys.valid);
	await provider.getByRole("button", { name: "Connect" }).click();
	await expect(provider.getByText("Connected", { exact: true })).toBeVisible();
	await expect(provider.getByText("1,250 credits")).toBeVisible();
	outside.account.credits = null;
	await provider.getByRole("button", { name: "Refresh balance" }).click();
	await expect(provider.getByText("did not give your balance")).toBeVisible();
	outside.account.credits = 1200.5;
	await provider.getByRole("button", { name: "Check key" }).click();
	await expect(provider.getByRole("status")).toHaveText("The provider accepts the saved key.");
	await page.reload();
	await expect(provider.getByText("Key last accepted")).toBeVisible();
	await expect(provider.getByText("1,200.5 credits")).toBeVisible();

	await provider.getByRole("button", { name: "Remove key" }).click();
	const dialog = page.getByRole("alertdialog");
	await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
	await dialog.getByRole("button", { name: "Remove key" }).click();
	await expect(provider.getByText("Not connected")).toBeVisible();

	// The refused key left an event that can be reported.
	await page.goto(`${studio.origin}/settings/diagnostics`);
	await page.getByText("Fixture Provider did not accept the API key.").click();
	await page.getByRole("link", { name: "Report to Fixture Provider" }).click();
	const report = page.getByRole("dialog", { name: "Provider support report" });
	await expect(report.getByLabel("Report")).toHaveValue(/Provider: Fixture Provider/);
	await expect(report.getByLabel("Report")).not.toHaveValue(/wrong-key/);
	await report.getByRole("button", { name: "Close" }).click();
	await expect(report).toHaveCount(0);
	await page.getByLabel("Level").selectOption("error");
	await page.getByRole("button", { name: "Show" }).click();
	await expect(page.getByText("No events.")).toBeVisible();
	await page.getByLabel("Level").selectOption("");
	await page.getByLabel("Provider").selectOption("fixture");
	await page.getByRole("button", { name: "Show" }).click();
	await expect(page.getByRole("list", { name: "Events" }).getByRole("listitem")).toHaveCount(1);
	await page.getByRole("button", { name: "Clear events" }).click();
	await page.getByRole("alertdialog").getByRole("button", { name: "Clear events" }).click();
	await expect(page.getByText("No events.")).toBeVisible();
});

test("privacy and appearance choices are kept", async ({ page, studio }) => {
	await page.goto(`${studio.origin}/settings/privacy`);
	const prompts = page.getByRole("switch", { name: "Save prompts" });
	await expect(prompts).toBeChecked();
	await prompts.click();
	await expect(page.getByText("Saved.")).toBeVisible();
	await page.reload();
	await expect(prompts).not.toBeChecked();
	await expect(page.getByRole("switch", { name: "Remove metadata from images" })).toBeChecked();

	await page.goto(`${studio.origin}/settings/appearance`);
	await expect(page.getByRole("radio", { name: "Dark" })).toBeChecked();
	await page.getByRole("radio", { name: "Light" }).check();
	await page.reload();
	await expect(page.locator("html")).toHaveAttribute("data-appearance", "light");
	await expect(page.getByRole("radio", { name: "Light" })).toBeChecked();
	await page.getByRole("radio", { name: "System" }).check();
	await expect(page.locator("html")).not.toHaveAttribute("data-appearance");
});

// In WebKit, routes no longer apply once the worker controls the page.
test.describe("without a service worker", () => {
	test.use({ serviceWorkers: "block" });

	test("activity shows progress without moving the studio", async ({ page, studio }) => {
		const item = { job: "1", title: "A model", provider: "Fixture Provider", state: "running" };
		const rest = { charging: [], catalog: "1" };
		let answer = { items: [{ ...item, progress: 20 }], more: 0, ...rest };
		const held = Promise.withResolvers<void>();
		await page.route("**/activity", async (route) => {
			await held.promise;
			await route.fulfill({ json: answer });
		});
		await page.goto(`${studio.origin}/image`);
		const preview = page.getByRole("region", { name: "Preview", exact: true });
		const top = () => preview.evaluate((element) => element.getBoundingClientRect().top);
		const idle = await top();
		held.resolve();
		const activity = page.getByRole("region", { name: "Activity" });
		await activity.getByRole("button", { expanded: false }).click();
		await expect(activity.getByRole("progressbar", { name: "A model" })).toHaveAttribute(
			"aria-valuenow",
			"20",
		);
		expect(await top()).toBe(idle);
		answer = { items: [{ ...item, progress: 60 }], more: 22, ...rest };
		await expect(activity.getByRole("listitem").getByText("Running 60%")).toBeVisible();
		await expect(activity.getByRole("link", { name: "and 22 more" })).toBeVisible();
		await page.keyboard.press("Escape");
		await page.setViewportSize({ width: 320, height: 800 });
		await page.evaluate(() => {
			document.documentElement.style.fontSize = "24px";
		});
		await expect(activity.getByRole("list")).toBeHidden();
		const wordmark = page.getByRole("link", { name: "Studio home" }).getByText("Siluet");
		await expect(wordmark).toBeHidden();
		const trigger = activity.getByRole("button");
		await trigger.click();
		await expect(activity.getByRole("list")).toBeVisible();
		answer = { items: [], more: 0, ...rest };
		await expect(activity.getByText("Nothing in progress")).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(trigger).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(page.getByRole("button", { name: "Menu", exact: true })).toBeFocused();
		await expect(trigger).toBeHidden();
		await expect(wordmark).toBeVisible();
	});
});

test("the mobile menu opens the studio and the gallery keeps its size while viewing a file", async ({
	page,
	studio,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(studio.origin);
	const menu = page.getByRole("button", { name: "Menu", exact: true });
	const drawer = page.getByRole("dialog");
	await menu.click();
	await drawer.getByRole("link", { name: "Image Studio" }).click();
	await expect(drawer).toBeHidden();
	await expect(page.getByRole("button", { name: "Show Tide study.webp" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await page.getByRole("button", { name: /Sketch 1.*Fixture Provider/ }).click();
	await expect(page.getByRole("combobox", { name: "Model" })).toHaveValue("Sketch 1");
	await expect(page.getByLabel("Prompt", { exact: true })).toBeVisible();
	await menu.click();
	await drawer.getByRole("link", { name: "Gallery" }).click();
	const size = page.getByRole("slider", { name: "Thumbnail size" });
	const tile = page.getByRole("button", { name: "Open Tide study.webp" });
	await size.press("Home");
	const small = await tile.evaluate((el) => el.clientWidth);
	await size.press("End");
	await expect.poll(() => tile.evaluate((el) => el.clientWidth)).toBeGreaterThan(small);
	await tile.click();
	await expect(page.getByRole("dialog")).toBeVisible();
	await page.goBack();
	await expect(size).toHaveValue("26");
});
