import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider } from "./owner-session";
import { test as studioTest } from "./studio-test";

type Studio = Awaited<ReturnType<typeof startStudio>>;

const test = studioTest.extend<{
	studio: { server: Studio; origin: string };
	unavailableDiagnostics: boolean;
}>({
	unavailableDiagnostics: [false, { option: true }],
	studio: async ({ page, unavailableDiagnostics }, use) => {
		const directory = await createOwnerDirectory();
		const fixtures = startProviderFixtures();
		let server = await startStudio(directory, "0", false, fixtures.env);
		try {
			await claimOwner(page, server, crypto.randomUUID());
			if (unavailableDiagnostics) {
				// A linked store file is refused, so diagnostics stay unavailable for the next run.
				const { port } = server.origin;
				await server.stop();
				const folder = join(directory, "diagnostics");
				await rm(folder, { recursive: true, force: true });
				await mkdir(folder, { mode: 0o700 });
				await writeFile(join(folder, "elsewhere"), "", { mode: 0o600 });
				await symlink(join(folder, "elsewhere"), join(folder, "diagnostics.db"));
				server = await startStudio(directory, port, false, fixtures.env);
			}
			await use({ server, origin: server.origin.origin });
		} finally {
			await server.stop();
			await fixtures.stop();
			await rm(directory, { recursive: true, force: true });
		}
	},
});

const categories = ["Providers", "Privacy", "Security", "Appearance", "Diagnostics"] as const;
const categoryNav = (page: Page) => page.getByRole("navigation", { name: "Settings" });
const category = (page: Page, name: (typeof categories)[number]) =>
	categoryNav(page).getByRole("link", { name, exact: true });

/** Whether the link lies wholly inside its scrolling row, clear of the row's edge fades. */
async function clearOfFades(link: Locator) {
	return link.evaluate((element) => {
		const list = element.closest("ul") as HTMLElement;
		const row = list.getBoundingClientRect();
		const box = element.getBoundingClientRect();
		const fade = 32;
		const start = list.hasAttribute("data-scrolled") ? fade : 0;
		const end = list.hasAttribute("data-at-end") ? 0 : fade;
		return box.left >= row.left + start - 0.5 && box.right <= row.right - end + 0.5;
	});
}

test("each category and ToAPIs sub-tab opens by keyboard, keeps focus and marks where you are", async ({
	page,
	studio,
}) => {
	const { origin } = studio;
	await page.goto(`${origin}/settings`);
	// Nothing is connected, so Settings opens Poyo.ai.
	await expect(page).toHaveURL(`${origin}/settings/providers/poyo`);
	await expect(page).toHaveTitle("Poyo.ai · Settings · Siluet");
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("Settings");
	await expect(category(page, "Providers")).toHaveAttribute("aria-current", "location");
	// The shell's Settings link points above every Settings page.
	await expect(
		page
			.getByRole("navigation", { name: "Studio navigation" })
			.getByRole("link", { name: "Settings", exact: true }),
	).toHaveAttribute("aria-current", "location");
	// Poyo.ai has one section, so it shows no sub-tabs and no Models page.
	await expect(page.getByRole("navigation", { name: "Poyo.ai sections" })).toHaveCount(0);

	const pages = {
		Privacy: ["/settings/privacy", "Privacy · Settings · Siluet"],
		Security: ["/settings/security", "Security · Settings · Siluet"],
		Appearance: ["/settings/appearance", "Appearance · Settings · Siluet"],
		Diagnostics: ["/settings/diagnostics", "Diagnostics · Settings · Siluet"],
	} as const;
	for (const name of ["Privacy", "Security", "Appearance", "Diagnostics"] as const) {
		const link = category(page, name);
		await link.focus();
		await page.keyboard.press("Enter");
		await expect(page).toHaveURL(origin + pages[name][0]);
		await expect(page).toHaveTitle(pages[name][1]);
		await expect(link).toHaveAttribute("aria-current", "page");
		await expect(categoryNav(page).locator("[aria-current]")).toHaveCount(1);
		// keepfocus: the link that was pressed keeps focus, so Tab continues from it.
		await expect(link).toBeFocused();
	}
	// Security's heading takes focus only after an action, never on navigation.
	await category(page, "Security").press("Enter");
	await expect(page.getByRole("heading", { name: "Security", level: 2 })).not.toBeFocused();

	// Tab order: the category links, in order.
	await category(page, "Providers").focus();
	for (const name of categories.slice(1)) {
		await page.keyboard.press("Tab");
		await expect(category(page, name)).toBeFocused();
	}

	await category(page, "Providers").press("Enter");
	const providers = page.getByRole("navigation", { name: "Providers" });
	const toapis = providers.getByRole("link", { name: "ToAPIs Disconnected" });
	await toapis.press("Enter");
	await expect(page).toHaveURL(`${origin}/settings/providers/toapis`);
	await expect(toapis).toHaveAttribute("aria-current", "page");
	await expect(toapis).toBeFocused();
	const sections = page.getByRole("navigation", { name: "ToAPIs sections" });
	const general = sections.getByRole("link", { name: "General" });
	const models = sections.getByRole("link", { name: "Models" });
	await expect(general).toHaveAttribute("aria-current", "page");
	await models.press("Enter");
	await expect(page).toHaveURL(`${origin}/settings/providers/toapis/models`);
	await expect(page).toHaveTitle("ToAPIs models · Settings · Siluet");
	await expect(models).toHaveAttribute("aria-current", "page");
	await expect(general).not.toHaveAttribute("aria-current");
	await expect(toapis).toHaveAttribute("aria-current", "location");
	await expect(models).toBeFocused();
	// Disconnected, Models says how to connect and links back to General.
	await expect(page.getByText("Connect a readable ToAPIs model key in Settings.")).toBeVisible();
	await page.getByRole("link", { name: "Connect ToAPIs" }).press("Enter");
	await expect(page).toHaveURL(`${origin}/settings/providers/toapis`);

	// Connected, Models lists every ledger ID in a disclosure that starts closed.
	await connectProvider(page, origin, "toapis", providerFixtureKeys.toapis);
	await page.goto(`${origin}/settings/providers/toapis/models`);
	const disclosure = page.getByText(/^Every ToAPIs image model \(\d+\)$/);
	await expect(disclosure).toBeVisible();
	await expect(page.getByText("doubao-seedream-5-5", { exact: true })).toBeHidden();
	await disclosure.click();
	await expect(page.locator("details").getByRole("listitem").first()).toContainText("· in Studio");

	// Poyo.ai has no Models page.
	const missing = await page.goto(`${origin}/settings/providers/poyo/models`);
	expect(missing?.status()).toBe(200);
	await expect(page.getByRole("heading", { name: "Not found", level: 1 })).toBeVisible();
});

test.describe("on a touch screen", () => {
	test.use({ hasTouch: true });
	test("at 320 px every category is reachable by keyboard, pointer and touch, and the current one is never under a fade", async ({
		page,
		studio,
	}) => {
		const { origin } = studio;
		// Opened on a wide window, then narrowed, the current category comes back into view.
		await page.goto(`${origin}/settings/diagnostics`);
		// Wait for the row: the page renders in the browser after load.
		await expect(category(page, "Diagnostics")).toHaveAttribute("aria-current", "page");
		await page.setViewportSize({ width: 320, height: 720 });
		await expect(category(page, "Diagnostics")).toBeInViewport({ ratio: 1 });
		await expect.poll(() => clearOfFades(category(page, "Diagnostics"))).toBe(true);
		await page.goto(`${origin}/settings/security`);
		const security = category(page, "Security");
		await expect(security).toHaveAttribute("aria-current", "page");
		expect(await clearOfFades(security)).toBe(true);
		const list = categoryNav(page).getByRole("list");
		// The row is wider than the screen and scrolls sideways.
		expect(await list.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);

		// Keyboard: Shift+Tab and Tab reach each link and bring it clear of the fades.
		const reached = async (name: (typeof categories)[number]) => {
			await expect(category(page, name)).toBeFocused();
			await expect(category(page, name)).toBeInViewport({ ratio: 1 });
			await expect.poll(() => clearOfFades(category(page, name))).toBe(true);
		};
		await security.focus();
		for (const name of ["Privacy", "Providers"] as const) {
			await page.keyboard.press("Shift+Tab");
			await reached(name);
		}
		for (const name of categories.slice(1)) {
			await page.keyboard.press("Tab");
			await reached(name);
		}
		await page.keyboard.press("Enter");
		await expect(page).toHaveURL(`${origin}/settings/diagnostics`);
		const diagnostics = category(page, "Diagnostics");
		await expect(list).toHaveAttribute("data-at-end", "");
		expect(await clearOfFades(diagnostics)).toBe(true);
		// Back keeps focus on Diagnostics, but the current category comes back into view.
		await page.goBack();
		await expect(page).toHaveURL(`${origin}/settings/security`);
		await expect(security).toHaveAttribute("aria-current", "page");
		await expect.poll(() => clearOfFades(security)).toBe(true);

		// Pointer: scroll the row back to its start, then click the first category.
		await list.evaluate((element) => {
			element.scrollLeft = 0;
		});
		await expect(list).not.toHaveAttribute("data-scrolled");
		await category(page, "Providers").click();
		await expect(page).toHaveURL(`${origin}/settings/providers/poyo`);
		await expect(list).not.toHaveAttribute("data-scrolled");

		// Touch: scroll the row as a swipe would, then tap the last category.
		await list.evaluate((element) => {
			element.scrollLeft = element.scrollWidth;
		});
		await expect(list).toHaveAttribute("data-at-end", "");
		await expect(diagnostics).toBeInViewport({ ratio: 1 });
		await diagnostics.tap();
		await expect(page).toHaveURL(`${origin}/settings/diagnostics`);
		expect(await clearOfFades(diagnostics)).toBe(true);

		// Every target in the row is at least 44 px tall.
		for (const name of categories) {
			const box = await category(page, name).boundingBox();
			expect(box?.height).toBeGreaterThanOrEqual(44);
		}
	});
});

test("Clear diagnostics asks first, holds while it runs, reports a failure in the dialog and returns focus", async ({
	page,
	studio,
}) => {
	const { origin } = studio;
	await page.goto(`${origin}/settings/diagnostics`);
	await expect(page.getByText("Events are kept for 30 days, within 16 MiB.")).toBeVisible();
	await expect(page.getByText("Recording", { exact: true })).toBeVisible();
	const trigger = page.getByRole("button", { name: "Clear diagnostics" });
	await expect(trigger).toBeEnabled();
	await expect(trigger).toHaveAccessibleDescription("Deletes every recorded event now.");

	const dialog = page.getByRole("alertdialog", { name: "Clear diagnostics?" });
	const cancel = dialog.getByRole("button", { name: "Cancel" });
	const confirm = dialog.getByRole("button", { name: "Clear diagnostics" });
	await trigger.press("Enter");
	await expect(dialog).toBeVisible();
	await expect(dialog).toHaveAttribute("data-state", "open");
	await expect(cancel).toBeFocused();
	// The description covers every paragraph.
	await expect(dialog).toHaveAccessibleDescription(
		/deletes every recorded diagnostic event.+cannot be undone\./s,
	);
	// The built styles reach Ark's parts: a hairline border, and a fixed, dimmed backdrop.
	await expect(dialog).toHaveCSS("border-top-width", "1px");
	await expect(page.locator('[data-scope="dialog"][data-part="backdrop"]')).toHaveCSS(
		"position",
		"fixed",
	);
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await expect(trigger).toBeFocused();

	// While Clear runs, Escape and the buttons do nothing; a failure shows in the dialog.
	const held = Promise.withResolvers<void>();
	let fail = true;
	await page.route(
		(url) => url.pathname === "/settings/diagnostics" && url.search === "?/clear",
		async (route) => {
			await held.promise;
			if (!fail) return route.continue();
			return route.fulfill({
				status: 503,
				contentType: "application/json",
				body: JSON.stringify({
					type: "failure",
					status: 503,
					data: JSON.stringify([{ message: 1 }, "Siluet could not clear diagnostics."]),
				}),
			});
		},
	);
	await trigger.press("Enter");
	await expect(cancel).toBeFocused();
	await confirm.press("Enter");
	await expect(dialog.getByRole("button", { name: "Clearing…" })).toHaveAttribute(
		"aria-disabled",
		"true",
	);
	await expect(cancel).toHaveAttribute("aria-disabled", "true");
	await page.keyboard.press("Escape");
	// Playwright treats aria-disabled as disabled; the click still reaches the button.
	await cancel.click({ force: true });
	await expect(dialog).toBeVisible();
	held.resolve();
	await expect(dialog.getByRole("alert")).toHaveText("Siluet could not clear diagnostics.");

	fail = false;
	await dialog.getByRole("button", { name: "Clear diagnostics" }).press("Enter");
	await expect(dialog).toHaveCount(0);
	await expect(
		page.getByRole("region", { name: "Clear diagnostics" }).getByRole("status"),
	).toHaveText("Diagnostics cleared.");
	await expect(trigger).toBeFocused();

	// A failure that leaves diagnostics unavailable disables the trigger while the dialog is
	// open, so Cancel returns focus to the section's heading.
	fail = true;
	await page.route(
		(url) => url.pathname === "/settings/diagnostics/__data.json",
		async (route) => {
			const response = await route.fetch();
			const json = await response.json();
			for (const node of json.nodes) {
				const fields = node?.data?.[0];
				if (fields?.canClear === undefined) continue;
				node.data[fields.state] = "unavailable";
				node.data[fields.canClear] = false;
				const status = node.data[fields.status];
				node.data[status.word] = "Unavailable";
				node.data[status.tone] = "neutral";
				status.note = node.data.push("Diagnostics could not be opened for this run.") - 1;
			}
			return route.fulfill({ response, json });
		},
	);
	await trigger.press("Enter");
	await expect(cancel).toBeFocused();
	await confirm.press("Enter");
	await expect(dialog.getByRole("alert")).toHaveText("Siluet could not clear diagnostics.");
	// The modal hides the page from the accessibility tree, so wait on the badge's text.
	await expect(page.getByText("Unavailable", { exact: true })).toBeVisible();
	// Confirm is off now; Cancel still works.
	await expect(confirm).toHaveAttribute("aria-disabled", "true");
	await confirm.press("Enter");
	await expect(dialog.getByRole("alert")).toHaveText("Siluet could not clear diagnostics.");
	await cancel.press("Enter");
	await expect(dialog).toHaveCount(0);
	await expect(trigger).toBeDisabled();
	await expect(page.getByRole("heading", { name: "Clear diagnostics", level: 2 })).toBeFocused();
});

test("an access error from Clear diagnostics closes the dialog and shows the access page", async ({
	page,
	studio,
}) => {
	await page.goto(`${studio.origin}/settings/diagnostics`);
	// The hook's answer to an action when the owner database needs recovery on the host.
	await page.route(
		(url) => url.pathname === "/settings/diagnostics" && url.search === "?/clear",
		(route) =>
			route.fulfill({
				status: 503,
				contentType: "application/json",
				body: JSON.stringify({
					type: "error",
					error: { message: "Recover on the host.", retry: false, recoveryRequired: true },
				}),
			}),
	);
	await page.getByRole("button", { name: "Clear diagnostics" }).press("Enter");
	const dialog = page.getByRole("alertdialog", { name: "Clear diagnostics?" });
	await dialog.getByRole("button", { name: "Clear diagnostics" }).press("Enter");
	await expect(page.getByRole("heading", { name: "Studio access" })).toBeVisible();
	await expect(page.getByRole("alert")).toHaveText("Recover on the host.");
	await expect(dialog).toHaveCount(0);
});

test("a signed-out browser opening Appearance goes to sign-in", async ({ browser, studio }) => {
	const context = await browser.newContext();
	try {
		const page = await context.newPage();
		await page.goto(`${studio.origin}/settings/appearance`);
		await expect(page).toHaveURL(`${studio.origin}/sign-in`);
		await expect(page.getByRole("navigation", { name: "Settings" })).toHaveCount(0);
	} finally {
		await context.close();
	}
});

test.describe("with diagnostics unavailable", () => {
	test.use({ unavailableDiagnostics: true });
	test("Clear diagnostics is disabled with its reason", async ({ page, studio }) => {
		await page.goto(`${studio.origin}/settings/diagnostics`);
		await expect(page.getByText("Unavailable", { exact: true })).toBeVisible();
		await expect(page.getByText(/Diagnostics could not be opened for this run/)).toBeVisible();
		const trigger = page.getByRole("button", { name: "Clear diagnostics" });
		await expect(trigger).toBeDisabled();
		await expect(trigger).toHaveAccessibleDescription(
			"Unavailable while diagnostics are unavailable for this run.",
		);
	});
});

test("old Settings addresses move with a 307, keep only the setup offer, and still refuse a foreign Host", async ({
	page,
	studio,
}) => {
	const { origin } = studio;
	const moved = async (path: string, headers: Record<string, string> = {}) => {
		const response = await page.request.get(origin + path, { maxRedirects: 0, headers });
		return {
			status: response.status(),
			location: response.headers().location,
			cache: response.headers()["cache-control"],
			sniff: response.headers()["x-content-type-options"],
		};
	};
	const to = (location: string) => ({ status: 307, location, cache: "no-store", sniff: "nosniff" });
	expect(await moved("/settings")).toEqual(to("/settings/providers"));
	expect(await moved("/settings/files?offer&next=%2F%2Fexample.com")).toEqual(
		to("/settings/privacy?offer"),
	);
	expect(await moved("/settings/files/state")).toEqual(to("/settings/privacy/state"));
	expect(await moved("/settings/providers?provider=toapis")).toEqual(
		to("/settings/providers/toapis"),
	);
	expect((await moved("/settings/files", { Host: "localhost" })).status).toBe(403);

	await page.goto(`${origin}/settings/files?offer`);
	await expect(page).toHaveURL(`${origin}/settings/privacy?offer`);
	await expect(page.getByRole("button", { name: "Continue to studio" })).toBeVisible();
	await expect(page.getByRole("banner")).toContainText("Settings / Privacy");
});

test("Appearance holds the theme, which Studio home no longer shows", async ({ page, studio }) => {
	const { origin } = studio;
	await page.goto(origin);
	await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
	await expect(page.getByLabel("Appearance")).toHaveCount(0);
	await page.goto(`${origin}/settings/appearance`);
	const theme = page.getByRole("group", { name: "Theme" });
	await expect(theme).toHaveAccessibleDescription(/Saved in this browser\./);
	await expect(theme.getByRole("radio", { name: "System" })).toBeChecked();
	await theme.getByRole("radio", { name: "Dark" }).check();
	await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
	expect(await page.evaluate(() => localStorage.getItem("siluet-appearance"))).toBe("dark");
	await page.reload();
	await expect(theme.getByRole("radio", { name: "Dark" })).toBeChecked();
	await expect(page.locator("html")).toHaveCSS("background-color", "rgb(21, 30, 46)");

	// Another tab chose Light: coming back to Appearance shows and applies it.
	await page.evaluate(() => localStorage.setItem("siluet-appearance", "light"));
	await category(page, "Privacy").click();
	await expect(page).toHaveTitle("Privacy · Settings · Siluet");
	await category(page, "Appearance").click();
	await expect(theme.getByRole("radio", { name: "Light" })).toBeChecked();
	await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
	// A value Siluet never stores means System.
	await page.evaluate(() => localStorage.setItem("siluet-appearance", "sepia"));
	await page.reload();
	await expect(theme.getByRole("radio", { name: "System" })).toBeChecked();
});
