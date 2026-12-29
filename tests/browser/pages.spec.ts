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
	await page.getByRole("radio", { name: "Dark" }).check();
	await page.reload();
	await expect(page.locator("html")).toHaveAttribute("data-appearance", "dark");
	await expect(page.getByRole("radio", { name: "Dark" })).toBeChecked();
});

// In WebKit, routes no longer apply once the worker controls the page.
test.describe("without a service worker", () => {
	test.use({ serviceWorkers: "block" });

	test("the activity strip shows progress and folds away on a small screen", async ({
		page,
		studio,
	}) => {
		const item = { job: "1", title: "A model", provider: "Fixture Provider", state: "running" };
		const rest = { charging: [], catalog: "1" };
		let answer = { items: [{ ...item, progress: 20 }], more: 0, ...rest };
		await page.route("**/activity", (route) => route.fulfill({ json: answer }));
		await page.goto(`${studio.origin}/jobs`);
		const strip = page.getByRole("region", { name: "Activity" });
		await expect(strip.getByRole("progressbar", { name: "A model" })).toHaveAttribute(
			"aria-valuenow",
			"20",
		);
		answer = { items: [{ ...item, progress: 60 }], more: 2, ...rest };
		await expect(strip.getByRole("listitem").getByText("Running 60%")).toBeVisible();
		await expect(strip.getByRole("link", { name: "and 2 more" })).toBeVisible();
		await page.setViewportSize({ width: 400, height: 800 });
		await expect(strip.getByRole("list")).toBeHidden();
		await strip.getByRole("button", { expanded: false }).click();
		await expect(strip.getByRole("list")).toBeVisible();
	});
});
