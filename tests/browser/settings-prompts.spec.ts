// Settings › Privacy › Save prompts (SPEC-stored-prompts "Save prompts in Privacy"): the row's
// count, the confirmation dialog's copy, Cancel and confirm, the setup offer, and the keyboard
// at 320 px in light and dark. Prompts are planted in the store's file while the studio is stopped;
// no provider is called.
import { randomUUID } from "node:crypto";
import { readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { openPromptFile } from "../../src/lib/server/db/prompt-store";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { startStudio } from "./built-studio";
import { ownerRequest, signInOwner } from "./owner-session";
import { test } from "./studio-test";

type Studio = Awaited<ReturnType<typeof startStudio>>;

async function claim(page: Page, studio: Studio, password = randomUUID()) {
	await expect.poll(studio.token).not.toBe("");
	await page.goto(new URL("/setup", studio.origin).href);
	await page.getByLabel("Claim token").fill(studio.token());
	await page.getByLabel("Username").fill("owner");
	await page.getByLabel("Password", { exact: true }).fill(password);
	await page.getByRole("button", { name: "Claim studio" }).click();
	await expect(page).toHaveURL(/\/settings\/security\?offer$/);
	return password;
}

/** Save `count` prompts in the current period's file while the studio is stopped. */
async function plant(directory: string, count: number, revision = 0) {
	const connection = await openPromptFile(join(directory, "prompts"), revision, { create: true });
	if (!connection) throw new Error("No prompt store.");
	try {
		for (let index = 0; index < count; index++)
			await connection.insert({
				claimId: randomUUID(),
				savedAt: Date.now(),
				studio: "image",
				prompt: `planted prompt ${index}`,
				draft: JSON.stringify({
					v: 1,
					provider: "poyo",
					model: "m",
					operation: "o",
					options: {},
					text: {},
				}),
			});
	} finally {
		await connection.close();
	}
}

/**
 * A claimed studio holding `count` saved prompts, signed in on `page`. `stuck` adds a link to
 * `prompts/`, which a deletion never unlinks, so every deletion is left unfinished.
 */
async function studioWith(
	page: Page,
	count: number,
	run: (studio: Studio, directory: string) => Promise<void>,
	stuck = false,
) {
	const directory = await createOwnerDirectory();
	let studio = await startStudio(directory, "0", false);
	try {
		const password = await claim(page, studio);
		await studio.stop();
		await plant(directory, count);
		if (stuck) {
			await writeFile(join(directory, "outside.txt"), "kept");
			await symlink(join(directory, "outside.txt"), join(directory, "prompts", "link"));
		}
		studio = await startStudio(directory, "0", false);
		await signInOwner(page, studio.origin.href, password, "owner");
		await run(studio, directory);
	} finally {
		await studio.stop();
		await rm(directory, { recursive: true, force: true });
	}
}

const promptSwitch = (page: Page) => page.getByRole("switch", { name: "Save prompts" });
const dialog = (page: Page) => page.getByRole("alertdialog", { name: "Are you sure?" });
const body = (count: string | null) =>
	[
		"Turning off Save prompts deletes every saved prompt from Siluet.",
		count,
		"Copies in a backup are not affected. Jobs stops showing them, and Run again can't fill them in. New jobs won't save their prompts.",
	]
		.filter(Boolean)
		.join(" ");
async function promptState(page: Page, origin: string) {
	return (
		await (await ownerRequest(page).get(new URL("/settings/privacy/state", origin).href)).json()
	).prompts;
}

async function cleaningState(page: Page, origin: string) {
	const { enabled, revision } = await (
		await ownerRequest(page).get(new URL("/settings/privacy/state", origin).href)
	).json();
	return { enabled, revision };
}
/** Hold every state read until `release` resolves. */
async function holdState(page: Page) {
	const release = Promise.withResolvers<void>();
	await page.route("**/settings/privacy/state", async (route) => {
		await release.promise;
		await route.fallback();
	});
	const read = page.waitForResponse((response) =>
		response.url().endsWith("/settings/privacy/state"),
	);
	return {
		async release() {
			release.resolve();
			await read;
			await page.unroute("**/settings/privacy/state");
			// Let the page apply what it read.
			await page.evaluate(
				() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
			);
		},
	};
}
/** Another tab turns Save prompts off and on again, so this tab's revision is stale. */
async function offAndOnElsewhere(page: Page, origin: string, revision: number) {
	const other = await page.context().newPage();
	await other.goto(new URL("/settings/privacy", origin).href);
	await promptSwitch(other).click();
	await dialog(other).getByRole("button", { name: "Turn off and delete" }).click();
	await expect(promptSwitch(other)).not.toBeChecked();
	await promptSwitch(other).click();
	await expect(promptSwitch(other)).toBeChecked();
	await expect.poll(async () => (await promptState(page, origin)).revision).toBe(revision);
	await other.close();
}

test("the row shows its count; the dialog asks first, Cancel restores the switch and confirming deletes", async ({
	page,
}) => {
	await studioWith(page, 128, async (studio, directory) => {
		const { origin } = studio;
		await page.goto(new URL("/settings/privacy", origin).href);
		await expect(promptSwitch(page)).toBeChecked();
		await expect(promptSwitch(page)).toHaveAccessibleDescription(
			/^Keep each job's prompt and options on this computer.*support reports\. 128 saved prompts$/,
		);
		await promptSwitch(page).click();
		await expect(dialog(page)).toBeVisible();
		// The count is in the description the dialog is announced with, from the first frame.
		expect(
			await dialog(page).evaluate((element) => {
				const ids = element.getAttribute("aria-describedby")?.split(" ") ?? [];
				return ids.map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
			}),
		).toContain("128 prompts are saved right now.");
		await expect(dialog(page)).toContainText(body("128 prompts are saved right now."));
		await expect(dialog(page).getByRole("button", { name: "Cancel" })).toBeFocused();
		await dialog(page).getByRole("button", { name: "Cancel" }).click();
		await expect(dialog(page)).toHaveCount(0);
		await expect(promptSwitch(page)).toBeChecked();
		await expect(promptSwitch(page)).toBeFocused();
		expect(await promptState(page, origin.href)).toEqual({
			enabled: true,
			revision: 0,
			count: 128,
			state: "available",
			remains: false,
		});
		await promptSwitch(page).click();
		await dialog(page).getByRole("button", { name: "Turn off and delete" }).click();
		await expect(dialog(page)).toHaveCount(0);
		await expect(promptSwitch(page)).not.toBeChecked();
		await expect(page.getByText("No saved prompts")).toBeVisible();
		await expect(page.getByRole("status")).toHaveText("Saved.");
		expect(await readdir(join(directory, "prompts"))).toEqual([]);
		// No saved prompt reached the browser's storage.
		const storage = await page.evaluate(
			() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }),
		);
		expect(storage).not.toContain("planted prompt");
		expect(await promptState(page, origin.href)).toEqual({
			enabled: false,
			revision: 1,
			count: 0,
			state: "available",
			remains: false,
		});
		// Turning on saves at once, with no dialog.
		await promptSwitch(page).click();
		await expect(promptSwitch(page)).toBeChecked();
		await expect(dialog(page)).toHaveCount(0);
		await expect.poll(async () => (await promptState(page, origin.href)).revision).toBe(2);
	});
});

test("the dialog says one, zero or leaves the count out when it is unknown", async ({ page }) => {
	await studioWith(page, 1, async ({ origin }) => {
		await page.goto(new URL("/settings/privacy", origin).href);
		await expect(page.getByText("1 saved prompt", { exact: true })).toBeVisible();
		await promptSwitch(page).click();
		await expect(dialog(page)).toContainText(body("1 prompt is saved right now."));
		await page.keyboard.press("Escape");
		await expect(promptSwitch(page)).toBeChecked();
		// The count is re-read on opening: unknown leaves its sentence out.
		await page.route("**/settings/privacy/state", (route) => route.abort());
		await promptSwitch(page).click();
		await expect(dialog(page).locator("p").first()).toHaveText(body(null));
		await dialog(page).getByRole("button", { name: "Cancel" }).click();
		await page.unroute("**/settings/privacy/state");
		await promptSwitch(page).click();
		await dialog(page).getByRole("button", { name: "Turn off and delete" }).click();
		await expect(promptSwitch(page)).not.toBeChecked();
		await promptSwitch(page).click();
		await expect(promptSwitch(page)).toBeChecked();
		await expect(page.getByText("No saved prompts")).toBeVisible();
		// Even at zero the dialog opens, and says a prompt saved meanwhile is deleted too.
		await promptSwitch(page).click();
		await expect(dialog(page)).toContainText(
			body("No prompts are saved right now. Any prompt saved before you confirm will be deleted."),
		);
	});
});

test("the setup offer shows both rows, asks before turning Save prompts off, and saves both on Continue", async ({
	page,
}) => {
	const directory = await createOwnerDirectory();
	const studio = await startStudio(directory, "0", false);
	try {
		const { origin } = studio;
		await claim(page, studio);
		await page.getByRole("link", { name: "Skip for now" }).click();
		await expect(page).toHaveURL(/\/settings\/privacy\?offer$/);
		await expect(page.getByRole("switch", { name: "Remove metadata before upload" })).toBeChecked();
		await expect(promptSwitch(page)).toBeChecked();
		// The switch changes only this page until Continue.
		await promptSwitch(page).click();
		await expect(dialog(page)).toHaveCount(0);
		await page.getByRole("button", { name: "Continue to studio" }).click();
		await expect(dialog(page)).toContainText(
			body("No prompts are saved right now. Any prompt saved before you confirm will be deleted."),
		);
		// Cancel keeps the offer open, with Save prompts back on.
		await dialog(page).getByRole("button", { name: "Cancel" }).click();
		await expect(page).toHaveURL(/\/settings\/privacy\?offer$/);
		await expect(promptSwitch(page)).toBeChecked();
		expect(await promptState(page, origin.href)).toMatchObject({ enabled: true, revision: 0 });
		await page.getByRole("switch", { name: "Remove metadata before upload" }).click();
		await promptSwitch(page).click();
		await page.getByRole("button", { name: "Continue to studio" }).click();
		await dialog(page).getByRole("button", { name: "Turn off and delete" }).click();
		await expect(page).toHaveURL(origin.href);
		const state = await (
			await ownerRequest(page).get(new URL("/settings/privacy/state", origin).href)
		).json();
		expect(state).toEqual({
			enabled: false,
			revision: 1,
			prompts: { enabled: false, revision: 1, count: 0, state: "available", remains: false },
		});
	} finally {
		await studio.stop();
		await rm(directory, { recursive: true, force: true });
	}
});

const offFailed = "Storing is off, but Siluet couldn't delete the saved prompts. Try again.";

test("a lost answer to a turn-off whose deletion failed keeps the dialog open with the failure", async ({
	page,
}) => {
	await studioWith(
		page,
		3,
		async ({ origin }) => {
			await page.goto(new URL("/settings/privacy", origin).href);
			// The server commits and answers; the browser never sees the answer.
			await page.route(
				(url) => url.pathname === "/settings/privacy" && url.search === "?/prompts",
				async (route) => {
					await route.fetch();
					await route.abort();
				},
			);
			await promptSwitch(page).click();
			await dialog(page).getByRole("button", { name: "Turn off and delete" }).click();
			await expect(dialog(page).getByRole("alert")).toHaveText(offFailed);
			await expect(dialog(page)).toBeVisible();
			await expect(page.getByRole("status")).not.toHaveText("Saved.");
			expect(await promptState(page, origin.href)).toMatchObject({
				enabled: false,
				state: "deleting",
			});
		},
		true,
	);
});

test("a lost answer to an offer whose deletion failed keeps the dialog open with the failure", async ({
	page,
}) => {
	await studioWith(
		page,
		3,
		async ({ origin }) => {
			await page.goto(new URL("/settings/privacy?offer", origin).href);
			await page.route(
				(url) => url.pathname === "/settings/privacy" && url.search === "?/offer",
				async (route) => {
					await route.fetch();
					await route.abort();
				},
			);
			await promptSwitch(page).click();
			await page.getByRole("button", { name: "Continue to studio" }).click();
			await dialog(page).getByRole("button", { name: "Turn off and delete" }).click();
			await expect(dialog(page).getByRole("alert")).toHaveText(offFailed);
			await expect(page.getByRole("status")).not.toHaveText("Saved.");
			expect(await promptState(page, origin.href)).toMatchObject({
				enabled: false,
				state: "deleting",
			});
		},
		true,
	);
});

test("a lost answer to Delete now while storing is on reads the remaining files, never saying Saved.", async ({
	page,
}) => {
	// The link in prompts/ is an earlier period's file a sweep never removes.
	await studioWith(
		page,
		2,
		async ({ origin }) => {
			await page.goto(new URL("/settings/privacy", origin).href);
			await expect(page.getByText("Some deleted prompt files remain.")).toBeVisible();
			await expect(promptSwitch(page)).toHaveAccessibleDescription(
				/saved prompts? Some deleted prompt files remain\.$/,
			);
			await page.route(
				(url) => url.pathname === "/settings/privacy" && url.search === "?/sweep",
				async (route) => {
					await route.fetch();
					await route.abort();
				},
			);
			await page.getByRole("button", { name: "Delete now" }).click();
			await expect(page.getByRole("alert")).toHaveText(
				"Siluet couldn't delete the remaining prompt files. Try again.",
			);
			await expect(page.getByRole("status")).not.toHaveText("Saved.");
			await expect(promptSwitch(page)).toBeChecked();
			expect(await promptState(page, origin.href)).toMatchObject({
				enabled: true,
				remains: true,
			});
		},
		true,
	);
});

test("an offer whose turn-on fails shows Save prompts off again, with the failure under the row", async ({
	page,
}) => {
	await studioWith(
		page,
		2,
		async ({ origin }) => {
			await page.goto(new URL("/settings/privacy", origin).href);
			await promptSwitch(page).click();
			await dialog(page).getByRole("button", { name: "Turn off and delete" }).click();
			await expect(dialog(page).getByRole("alert")).toHaveText(offFailed);
			await expect(page.getByText(/in a backup made with hard links, remove it/)).toBeVisible();
			await page.goto(new URL("/settings/privacy?offer", origin).href);
			await expect(promptSwitch(page)).not.toBeChecked();
			await promptSwitch(page).click();
			await expect(promptSwitch(page)).toBeChecked();
			await page.getByRole("button", { name: "Continue to studio" }).click();
			await expect(page.getByRole("alert")).toHaveText(
				"Siluet couldn't delete the saved prompts, so Save prompts stays off. Try again.",
			);
			await expect(promptSwitch(page)).not.toBeChecked();
			await expect(page).toHaveURL(/\/settings\/privacy\?offer$/);
			expect(await promptState(page, origin.href)).toMatchObject({
				enabled: false,
				state: "deleting",
			});
		},
		true,
	);
});

for (const appearance of ["light", "dark"] as const)
	test(`Save prompts works by keyboard at 320 px in ${appearance}`, async ({ page }) => {
		await page.setViewportSize({ width: 320, height: 640 });
		await page.addInitScript(
			(value) => localStorage.setItem("siluet-appearance", value),
			appearance,
		);
		await studioWith(page, 2, async ({ origin }) => {
			await page.goto(new URL("/settings/privacy", origin).href);
			await expect(page.locator("html")).toHaveAttribute("data-appearance", appearance);
			await promptSwitch(page).focus();
			await page.keyboard.press("Space");
			await expect(dialog(page)).toBeVisible();
			await expect(dialog(page).getByRole("button", { name: "Cancel" })).toBeFocused();
			await page.keyboard.press("Enter");
			await expect(dialog(page)).toHaveCount(0);
			await expect(promptSwitch(page)).toBeChecked();
			await expect(promptSwitch(page)).toBeFocused();
			await page.keyboard.press("Space");
			await expect(dialog(page).getByRole("button", { name: "Cancel" })).toBeFocused();
			await page.keyboard.press("Tab");
			await expect(dialog(page).getByRole("button", { name: "Turn off and delete" })).toBeFocused();
			// Both buttons stay in view at 320 px, and nothing scrolls sideways.
			for (const name of ["Cancel", "Turn off and delete"])
				await expect(dialog(page).getByRole("button", { name })).toBeInViewport();
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
				320,
			);
			await page.keyboard.press("Enter");
			await expect(dialog(page)).toHaveCount(0);
			await expect(promptSwitch(page)).not.toBeChecked();
			await expect(page.getByText("No saved prompts")).toBeVisible();
			// Every control is at least 44 px tall.
			const box = await page
				.getByRole("switch", { name: "Save prompts" })
				.locator("..")
				.boundingBox();
			expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
		});
	});

test("a conflict in the offer's dialog refreshes the count and still turns off only on a fresh confirmation", async ({
	page,
}) => {
	await studioWith(page, 2, async ({ origin }) => {
		await page.goto(new URL("/settings/privacy?offer", origin).href);
		// The owner's cleaning choice outlives a conflict on Save prompts alone.
		await page.getByRole("switch", { name: "Remove metadata before upload" }).click();
		await promptSwitch(page).click();
		await page.getByRole("button", { name: "Continue to studio" }).click();
		await expect(dialog(page)).toContainText("2 prompts are saved right now.");
		// Another tab turns Save prompts off and on again, so this tab's revision is stale.
		const other = await page.context().newPage();
		await other.goto(new URL("/settings/privacy", origin).href);
		await promptSwitch(other).click();
		await dialog(other).getByRole("button", { name: "Turn off and delete" }).click();
		await expect(promptSwitch(other)).not.toBeChecked();
		await promptSwitch(other).click();
		await expect(promptSwitch(other)).toBeChecked();
		await expect.poll(async () => (await promptState(page, origin.href)).revision).toBe(2);
		await other.close();
		await dialog(page).getByRole("button", { name: "Turn off and delete" }).click();
		await expect(dialog(page).getByRole("alert")).toHaveText("Changed in another tab");
		await expect(dialog(page)).toContainText(
			"No prompts are saved right now. Any prompt saved before you confirm will be deleted.",
		);
		expect(await promptState(page, origin.href)).toMatchObject({ enabled: true, revision: 2 });
		// Confirming again turns storing off, never Continue with it on.
		await dialog(page).getByRole("button", { name: "Turn off and delete" }).click();
		await expect(page).toHaveURL(origin.href);
		expect(await promptState(page, origin.href)).toMatchObject({
			enabled: false,
			revision: 3,
			state: "available",
		});
		expect(await cleaningState(page, origin.href)).toEqual({ enabled: false, revision: 1 });
	});
});

test("an offer whose answer is lost and that saved nothing shows the failure in the dialog, with both switches as stored", async ({
	page,
}) => {
	await studioWith(page, 2, async ({ origin }) => {
		await page.goto(new URL("/settings/privacy?offer", origin).href);
		// The request never reaches the server.
		await page.route(
			(url) => url.pathname === "/settings/privacy" && url.search === "?/offer",
			(route) => route.abort(),
		);
		const cleaning = page.getByRole("switch", { name: "Remove metadata before upload" });
		await cleaning.click();
		await expect(cleaning).not.toBeChecked();
		await promptSwitch(page).click();
		await page.getByRole("button", { name: "Continue to studio" }).click();
		await dialog(page).getByRole("button", { name: "Turn off and delete" }).click();
		await expect(dialog(page).getByRole("alert")).toHaveText(
			"Siluet could not save this setting. Try again.",
		);
		await expect(page.getByRole("status")).toHaveText("");
		// Behind the modal, both switches show what is stored.
		await dialog(page).getByRole("button", { name: "Cancel" }).click();
		await expect(cleaning).toBeChecked();
		await expect(promptSwitch(page)).toBeChecked();
		// An answer that cannot be checked either is reported in the dialog too.
		await page.route("**/settings/privacy/state", (route) => route.abort());
		await promptSwitch(page).click();
		await page.getByRole("button", { name: "Continue to studio" }).click();
		await dialog(page).getByRole("button", { name: "Turn off and delete" }).click();
		await expect(dialog(page).getByRole("alert")).toHaveText(
			"Siluet could not confirm whether this setting was saved. Reload Settings to check.",
		);
		await page.unroute("**/settings/privacy/state");
		expect(await promptState(page, origin.href)).toMatchObject({ enabled: true, revision: 0 });
	});
});

test("a switch turned back on while the count is read opens no dialog and deletes nothing", async ({
	page,
}) => {
	await studioWith(page, 2, async ({ origin }) => {
		await page.goto(new URL("/settings/privacy", origin).href);
		const held = await holdState(page);
		await promptSwitch(page).click();
		await expect(promptSwitch(page)).not.toBeChecked();
		await promptSwitch(page).click();
		await expect(promptSwitch(page)).toBeChecked();
		await held.release();
		await expect(dialog(page)).toHaveCount(0);
		await expect(promptSwitch(page)).toBeChecked();
		expect(await promptState(page, origin.href)).toMatchObject({
			enabled: true,
			revision: 0,
			count: 2,
		});
		// Turned off again, it asks with the count.
		await promptSwitch(page).click();
		await expect(dialog(page)).toContainText("2 prompts are saved right now.");
	});
});

test("while the offer reads the count, Continue waits, and a switch turned back on opens no dialog", async ({
	page,
}) => {
	await studioWith(page, 2, async ({ origin }) => {
		await page.goto(new URL("/settings/privacy?offer", origin).href);
		const proceed = page.getByRole("button", { name: "Continue to studio" });
		await promptSwitch(page).click();
		const held = await holdState(page);
		await proceed.click();
		await expect(proceed).toBeDisabled();
		await promptSwitch(page).click();
		await expect(promptSwitch(page)).toBeChecked();
		await held.release();
		await expect(dialog(page)).toHaveCount(0);
		await expect(proceed).toBeEnabled();
		await proceed.click();
		await expect(page).toHaveURL(origin.href);
		expect(await promptState(page, origin.href)).toMatchObject({
			enabled: true,
			revision: 0,
			count: 2,
		});
	});
});

for (const offer of [false, true])
	test(`a lost answer after another tab's change shows the conflict and the count read now${offer ? " in the offer" : ""}`, async ({
		page,
	}) => {
		await studioWith(page, 3, async ({ origin }) => {
			await page.goto(new URL(`/settings/privacy${offer ? "?offer" : ""}`, origin).href);
			if (offer) await page.getByRole("switch", { name: "Remove metadata before upload" }).click();
			await promptSwitch(page).click();
			if (offer) await page.getByRole("button", { name: "Continue to studio" }).click();
			await expect(dialog(page)).toContainText("3 prompts are saved right now.");
			await offAndOnElsewhere(page, origin.href, 2);
			// The stale action reaches the server, but its conflict response is lost.
			const action = offer ? "?/offer" : "?/prompts";
			const lost = (url: URL) => url.pathname === "/settings/privacy" && url.search === action;
			await page.route(lost, async (route) => {
				await route.fetch();
				await route.abort();
			});
			await dialog(page).getByRole("button", { name: "Turn off and delete" }).click();
			await expect(dialog(page).getByRole("alert")).toHaveText("Changed in another tab");
			await expect(dialog(page)).toContainText(
				"No prompts are saved right now. Any prompt saved before you confirm will be deleted.",
			);
			await page.unroute(lost);
			expect(await promptState(page, origin.href)).toMatchObject({ enabled: true, revision: 2 });
			// Confirming again is a fresh confirmation at the revision read now.
			await dialog(page).getByRole("button", { name: "Turn off and delete" }).click();
			if (offer) {
				await expect(page).toHaveURL(origin.href);
				expect((await cleaningState(page, origin.href)).enabled).toBe(false);
			} else await expect(dialog(page)).toHaveCount(0);
			expect(await promptState(page, origin.href)).toMatchObject({
				enabled: false,
				revision: 3,
				state: "available",
			});
		});
	});

test("an offer whose lost answer turned storing off shows both switches as stored, so Continue asks again", async ({
	page,
}) => {
	await studioWith(page, 2, async ({ origin }) => {
		await page.goto(new URL("/settings/privacy?offer", origin).href);
		await promptSwitch(page).click();
		await page.getByRole("button", { name: "Continue to studio" }).click();
		await expect(dialog(page)).toBeVisible();
		// The switch behind the modal shows on, however it came to differ from the confirmed choice.
		await page
			.locator('input[aria-labelledby="prompts-title"]')
			.evaluate((element: HTMLInputElement) => element.click());
		await expect(page.locator('input[aria-labelledby="prompts-title"]')).toBeChecked();
		// The server commits the turn-off and answers; the browser never sees the answer.
		await page.route(
			(url) => url.pathname === "/settings/privacy" && url.search === "?/offer",
			async (route) => {
				await route.fetch();
				await route.abort();
			},
		);
		await dialog(page).getByRole("button", { name: "Turn off and delete" }).click();
		await expect(page.getByRole("status")).toHaveText("Saved.");
		await expect(dialog(page)).toHaveCount(0);
		await expect(promptSwitch(page)).not.toBeChecked();
		expect(await promptState(page, origin.href)).toMatchObject({ enabled: false, revision: 1 });
		// Continue never turns storing back on behind the owner's back: it asks first.
		await page.getByRole("button", { name: "Continue to studio" }).click();
		await expect(dialog(page)).toBeVisible();
		expect(await promptState(page, origin.href)).toMatchObject({ enabled: false, revision: 1 });
	});
});

test("a metadata save in flight leaves the Save prompts confirmation available", async ({
	page,
}) => {
	await studioWith(page, 1, async ({ origin }) => {
		await page.goto(new URL("/settings/privacy", origin).href);
		const held = await holdState(page);
		const cleaning = page.getByRole("switch", { name: "Remove metadata before upload" });
		const release = Promise.withResolvers<void>();
		await page.route(
			(url) => url.search === "?/cleaning",
			async (route) => {
				await release.promise;
				await route.continue();
			},
		);
		try {
			await promptSwitch(page).click();
			await cleaning.click();
			await expect(cleaning).toBeDisabled();
			await held.release();
			await expect(dialog(page)).toBeVisible();
			await dialog(page).getByRole("button", { name: "Cancel" }).click();
			await expect(promptSwitch(page)).toBeChecked();
		} finally {
			release.resolve();
		}
		await expect(cleaning).toBeEnabled();
	});
});
