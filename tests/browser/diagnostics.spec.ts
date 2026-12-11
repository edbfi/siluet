import { rm } from "node:fs/promises";
import { expect } from "@playwright/test";
import { openInstallation } from "../../src/lib/server/db/installation";
import { createDiagnostics } from "../../src/lib/server/services/diagnostics/recorder";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { startStudio } from "./built-studio";
import { claimOwner, signInOwner } from "./owner-session";
import { test as studioTest } from "./studio-test";

const path = "/settings/diagnostics";
const job = "e9224436-13ac-400f-a805-2a7c33beaffa";
const requestId = "fixture-upload-refusal";
const key = "sk-private-sentinel-for-diagnostics";
const prompt = "Blue feather under a small bridge";
const filename = "Owners private reference";
const absolutePath = "/tmp/private/file-to-hide";

const test = studioTest.extend<{ directory: string }>({
	// biome-ignore lint/correctness/noEmptyPattern: Playwright requires destructured fixture arguments.
	directory: async ({}, use) => {
		const directory = await createOwnerDirectory();
		try {
			const installation = await openInstallation(directory);
			await installation.close();
			const recorder = await createDiagnostics(directory, { interval: null });
			try {
				for (let i = 1; i <= 105; i++) {
					recorder.record({
						type: i === 105 ? "upload.attempt.failed" : "upload.failed",
						provider: "poyo",
						detail: { position: i },
					});
					if (i % 16 === 0) await recorder.flush();
				}
				recorder.record({
					type: "upload.failed",
					provider: "toapis",
					model: "doubao-seedream-5-5",
					ids: { job },
					attempt: { n: 2, of: 6 },
					http: {
						method: "POST",
						endpoint: "https://toapis.com/v1/uploads/images",
						status: 429,
						ms: 125,
					},
					sensitive: { credential: key, texts: [prompt], filenames: [filename] },
					response: {
						headers: { "x-request-id": requestId },
						body: JSON.stringify({
							error: {
								code: "rate_limited",
								message: `Refused ${key}, ${prompt}, ${filename}, ${absolutePath}`,
							},
						}),
					},
				});
			} finally {
				await recorder.close();
			}
			await use(directory);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	},
});

test("the built log pages older and newer, keeps filters in history and opens safe event details", async ({
	browserName,
	page,
	directory,
}) => {
	const studio = await startStudio(directory);
	try {
		await claimOwner(page, studio, crypto.randomUUID());
		await page.addInitScript(() => {
			Object.defineProperty(navigator.clipboard, "writeText", {
				configurable: true,
				value: () => Promise.reject(new Error("Fixture clipboard denial")),
			});
		});
		await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
		await page.setViewportSize({ width: 320, height: 720 });
		await page.goto(`${studio.origin.origin}${path}?category=upload`);

		const results = page.getByRole("heading", { name: "Diagnostic log" });
		const rows = page.getByRole("list", { name: "Diagnostic log" }).getByRole("listitem");
		await expect(rows).toHaveCount(50);
		await expect(rows.first()).toHaveCSS("content-visibility", "auto");
		await expect(page.locator("html")).toHaveCSS("background-color", "rgb(21, 30, 46)");
		const warning = page.getByText("Warning", { exact: true }).and(page.locator(".badge"));
		await expect(warning).toHaveCSS("color", "rgb(244, 205, 121)");
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

		const older = page.getByRole("link", { name: "Older" });
		const newer = page.getByRole("link", { name: "Newer" });
		const oldCursor = await older.getAttribute("href");
		if (!oldCursor) throw new Error("Missing Older link");
		await older.press("Enter");
		await expect(results).toBeFocused();
		await expect(rows).toHaveCount(50);
		// The pager follows the filters in tab order, ahead of the 50 disclosure buttons.
		await page.getByRole("button", { name: "Apply filters" }).focus();
		await page.keyboard.press("Tab");
		await expect(newer).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(older).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(rows).toHaveCount(6);
		await expect(page.getByText("Showing 6 events")).toBeVisible();
		await newer.press("Enter");
		await expect(rows).toHaveCount(50);
		await newer.press("Enter");
		await expect(newer).toHaveCount(0);

		await page.getByLabel("Provider", { exact: true }).selectOption("toapis");
		await page.getByRole("button", { name: "Apply filters" }).press("Enter");
		await expect(page).toHaveURL(/[?&]provider=toapis(?:&|$)/);
		await expect(results).toBeFocused();
		await expect(rows).toHaveCount(1);

		const trigger = rows.getByRole("button", { name: /upload stopped/i });
		await expect(trigger).toHaveAttribute("aria-expanded", "false");
		await expect(trigger).toHaveAttribute("aria-controls", /.+/);
		expect((await trigger.boundingBox())?.height).toBeGreaterThanOrEqual(44);
		await expect(rows.getByRole("heading", { name: "Provider text" })).toHaveCount(0);
		await trigger.press("Enter");
		const details = page.locator(`[id="${await trigger.getAttribute("aria-controls")}"]`);
		await expect(trigger).toHaveAttribute("data-state", "open");
		await expect(details).toHaveCSS("border-top-width", "1px");
		await expect(details).toContainText(requestId);
		await expect(details).toContainText("[token hidden]");
		await expect(details).toContainText("rate_limited");
		await details.getByRole("button", { name: "Copy error" }).press("Enter");
		const copy = details.getByRole("textbox", { name: "Error text" });
		await expect(copy).toBeFocused();
		await expect(copy).toHaveValue(/upload stopped.*rate_limited.*\[token hidden\]/is);
		await expect(rows.getByRole("link", { name: /View job/ })).toHaveAttribute(
			"href",
			`/jobs#job-${job}`,
		);
		const html = await page.content();
		for (const secret of [key, prompt, filename, absolutePath]) {
			expect(html).not.toContain(secret);
			expect(await copy.inputValue()).not.toContain(secret);
		}
		if (browserName === "chromium") {
			const expected = await copy.inputValue();
			await page
				.context()
				.grantPermissions(["clipboard-read", "clipboard-write"], { origin: studio.origin.origin });
			await page.evaluate(() => Reflect.deleteProperty(navigator.clipboard, "writeText"));
			await details.getByRole("button", { name: "Copy error" }).press("Enter");
			await expect(details.getByText("Copied", { exact: true })).toBeVisible();
			expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
		}
		await trigger.press("Enter");
		await expect(details).toHaveCount(0);

		await page.emulateMedia({ colorScheme: "light" });
		await page.reload();
		await expect(page.getByLabel("Provider", { exact: true })).toHaveValue("toapis");
		await expect(rows).toHaveCount(1);
		await expect(page.locator("html")).toHaveCSS("background-color", "rgb(242, 245, 250)");
		await page.goBack();
		await expect(rows).toHaveCount(50);
		await expect(warning).toHaveCSS("color", "rgb(119, 83, 16)");

		await page.getByLabel("Category", { exact: true }).selectOption("app");
		await page.getByLabel("Provider", { exact: true }).selectOption("toapis");
		await page.getByRole("button", { name: "Apply filters" }).press("Enter");
		await expect(page.getByText("No events match these filters.")).toBeVisible();
		await expect(page.getByText("Showing 0 events")).toBeVisible();
		await page.goto(`${studio.origin.origin}${path}?from=2026-12-10T12:00:00%2B01:00`);
		await expect(page.getByLabel("From (UTC)")).toHaveAccessibleDescription(
			"Enter a valid date and time in UTC.",
		);
		await expect(rows).toHaveCount(0);

		await page.getByRole("button", { name: "Clear diagnostics" }).press("Enter");
		await page
			.getByRole("alertdialog")
			.getByRole("button", { name: "Clear diagnostics" })
			.press("Enter");
		await expect(page.getByText("Diagnostics cleared.", { exact: true })).toBeVisible();
		await page.goto(studio.origin.origin + oldCursor);
		await expect(page.getByText("Diagnostics were cleared.", { exact: true })).toBeVisible();
		await page.getByRole("link", { name: "Show newest" }).press("Enter");
		await expect(page).not.toHaveURL(/[?&]before=/);
		await expect(results).toBeFocused();
	} finally {
		await studio.stop();
	}
});

test("diagnostic data needs a current bearer and a same-origin read", async ({
	page,
	directory,
}) => {
	const studio = await startStudio(directory);
	try {
		const password = crypto.randomUUID();
		const old = await claimOwner(page, studio, password);
		const current = await signInOwner(page, studio.origin.origin, password);
		if (!("bearer" in current)) throw new Error("Missing test bearer");
		const url = studio.origin.origin + path;
		const data = `${url}/__data.json?job=${job}`;
		const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
		const allowed = await page.request.get(data, { headers: bearer(current.bearer) });
		expect(allowed.status()).toBe(200);
		expect(allowed.headers()["cache-control"]).toBe("no-store");
		const payload = await allowed.text();
		expect(payload).toContain(requestId);
		for (const secret of [key, prompt, filename, absolutePath])
			expect(payload).not.toContain(secret);

		const shell = await page.request.get(url, { headers: bearer(current.bearer) });
		expect(shell.status()).toBe(200);
		expect(await shell.text()).not.toContain(requestId);
		for (const [status, headers] of [
			[401, {}],
			[401, bearer(old.bearer)],
			[403, { ...bearer(current.bearer), origin: "https://foreign.example" }],
			[403, { ...bearer(current.bearer), "sec-fetch-site": "cross-site" }],
		] as const) {
			const response = await page.request.get(data, { headers, maxRedirects: 0 });
			expect(response.status()).toBe(status);
			expect(response.headers()["cache-control"]).toBe("no-store");
			expect(await response.text()).not.toContain(requestId);
		}
	} finally {
		await studio.stop();
	}
});
