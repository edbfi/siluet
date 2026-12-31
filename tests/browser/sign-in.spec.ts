import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { TOTP } from "otpauth";
import { fixtureKeys } from "../fixtures/driver";
import { claimStudio, enterStudio, password, reopen, signIn, test } from "./studio-test";

test("a new studio is claimed, shows its recovery key until it was copied, and opens", async ({
	page,
	start,
}) => {
	const studio = await start({ data: "unclaimed" });
	const { origin } = studio;
	await claimStudio(page, studio);
	await page.goto(`${origin}/recovery-key`);
	await expect(page).toHaveURL(`${origin}/settings/security?offer`);
	expect((await page.request.get(`${origin}/setup`)).status()).toBe(404);
});

test("nothing but the recovery key is there until it was saved", async ({ page, start }) => {
	const studio = await start({ data: "unclaimed" });
	const { origin } = studio;
	await page.goto(origin);
	await page.getByLabel("Claim token").fill(await studio.claimToken());
	await page.getByLabel("Username", { exact: true }).fill("ada");
	await page.getByLabel("Password", { exact: true }).fill(password);
	await page.getByRole("button", { name: "Claim studio" }).click();
	const words = page.getByRole("listitem");
	await expect(words).toHaveCount(24);
	const shown = await words.allInnerTexts();
	await page.getByRole("button", { name: "I have saved them" }).click();
	await expect(words).toHaveCount(0);
	await expect(page.getByLabel(/^Word /)).toHaveCount(2);
	for (const field of await page.getByLabel(/^Word /).all()) await field.fill("wrong");
	await page.getByRole("button", { name: "Open my studio" }).click();
	await expect(page.getByRole("alert")).toHaveText("That does not match. Check your copy.");
	await page.goto(`${origin}/gallery`);
	await expect(page).toHaveURL(`${origin}/recovery-key`);
	await expect(words).toHaveCount(24);
	expect(await words.allInnerTexts()).toEqual(shown);

	// A step that was left open has other words next time.
	await studio.stop();
	await start({ data: "unclaimed", port: new URL(origin).port });
	await page.goto(origin);
	await signIn(page);
	await expect(page).toHaveURL(`${origin}/recovery-key`);
	await expect(words).toHaveCount(24);
	expect(await words.allInnerTexts()).not.toEqual(shown);
});

test("the owner stays signed in through reloads, gives the password after a restart, and signs out everywhere", async ({
	page,
	context,
	start,
	studio,
}) => {
	const { origin } = studio;
	await page.goto(origin);
	await expect(page.getByText("ada", { exact: true })).toBeVisible();
	const other = await context.newPage();
	await other.goto(`${origin}/gallery`);
	await expect(other.getByRole("heading", { name: "Gallery" })).toBeVisible();

	await studio.stop();
	const again = await start({ port: new URL(origin).port });
	expect(again.origin).toBe(origin);
	// It meets the lock, and must not go on once the owner is back.
	await page.getByRole("button", { name: "Sign out" }).click();
	await reopen(other);
	await expect(other.getByRole("heading", { name: "Gallery" })).toBeVisible();
	// The other tab of this browser needs no password of its own.
	await expect(page.getByText("ada", { exact: true })).toBeVisible();
	await page.reload();
	await expect(page.getByText("ada", { exact: true })).toBeVisible();

	await page.getByRole("button", { name: "Sign out" }).click();
	await expect(page).toHaveURL(`${origin}/sign-in`);
	await expect(other).toHaveURL(`${origin}/sign-in`, { timeout: 20_000 });
	await page.goto(`${origin}/settings/security`);
	await expect(page).toHaveURL(`${origin}/sign-in`);

	await page.getByLabel("Username", { exact: true }).fill("ada");
	await page.getByLabel("Password", { exact: true }).fill("not the passphrase at all");
	await page.getByRole("button", { name: "Sign in" }).click();
	await expect(page.getByRole("alert")).toHaveText("Check your username and password.");
	await signIn(page);
	await expect(page.getByText("ada", { exact: true })).toBeVisible();
	// The other tab notices and joins.
	await expect(other).toHaveURL(`${origin}/`);
});

test("a second browser keeps the studio open, and the last one to sign out locks it", async ({
	page,
	browser,
	studio,
}) => {
	const { origin } = studio;
	const elsewhere = await browser.newContext();
	const second = await elsewhere.newPage();
	await enterStudio(second, studio);
	await page.goto(origin);
	await page.getByRole("button", { name: "Sign out" }).click();
	const dialog = page.getByRole("alertdialog", { name: "Sign out?" });
	await expect(dialog).toContainText("Siluet stays open");
	await dialog.getByRole("button", { name: "Sign out" }).click();
	await expect(page).toHaveURL(`${origin}/sign-in`);
	await second.reload();
	await expect(second.getByText("ada", { exact: true })).toBeVisible();
	await second.getByRole("button", { name: "Sign out" }).click();
	await expect(second).toHaveURL(`${origin}/sign-in`);
	await enterStudio(second, studio);
	await elsewhere.close();
});

test("signing out with a running job says what happens to it, and its file is there after the next sign-in", async ({
	page,
	studio,
	folder,
	outside,
}) => {
	const { origin } = studio;
	await page.goto(`${origin}/settings/providers`);
	await page.getByLabel("API key").fill(fixtureKeys.valid);
	await page.getByRole("button", { name: "Connect" }).click();
	await expect(page.getByText("Connected", { exact: true })).toBeVisible();
	await page.goto(`${origin}/video`);
	await page.getByRole("combobox", { name: "Model" }).fill("reel");
	await page.getByRole("option", { name: "Reel 2 (Generate)" }).click();
	await page.getByLabel("Prompt", { exact: true }).fill("A harbor at dawn");
	await page.getByRole("button", { name: "Send", exact: true }).click();
	await expect.poll(() => outside.submissions.length).toBe(1);

	await page.getByRole("link", { name: "Studio home" }).click();
	const unfinished = page.getByRole("region", { name: "Unfinished jobs" });
	await expect(unfinished.getByText("Running")).toBeVisible();
	await page.getByRole("button", { name: "Sign out" }).click();
	const dialog = page.getByRole("alertdialog", { name: "Sign out?" });
	await expect(dialog).toContainText("Siluet saves their files after your next sign-in");
	await dialog.getByRole("button", { name: "Sign out" }).click();
	await expect(page).toHaveURL(`${origin}/sign-in`);
	outside.finish("task-1", [await readFile(join(folder, "tide.webm"))]);

	await signIn(page);
	const recent = page.getByRole("region", { name: "Recent work" });
	await expect(recent.getByRole("link", { name: /^Open A harbor at dawn, / })).toBeVisible();
	await expect(unfinished).toHaveCount(0);
	expect(outside.submissions).toHaveLength(1);
});

test("an authenticator is added, asked for at sign-in, and recovered with a code", async ({
	page,
	studio,
}) => {
	await page.getByLabel("Current password").fill(password);
	await page.getByRole("button", { name: "Set up authenticator" }).click();
	const secret = await page.locator("code").innerText();
	await expect(page.getByAltText("Authenticator setup QR code")).toBeVisible();
	const code = page.getByLabel("New authenticator code");
	await code.fill("000000");
	await page.getByRole("button", { name: "Confirm authenticator" }).click();
	await expect(page.getByRole("alert")).toContainText("Check the code");
	await code.fill(new TOTP({ secret }).generate());
	await page.getByRole("button", { name: "Confirm authenticator" }).click();

	const dialog = page.getByRole("dialog", { name: "Save your backup codes" });
	await expect(dialog.getByRole("listitem")).toHaveCount(10);
	const codes = await dialog.getByRole("listitem").allInnerTexts();
	await page.keyboard.press("Escape");
	await expect(dialog).toBeVisible();
	await dialog.getByRole("button", { name: "Done" }).click();
	await expect(page).toHaveURL(`${studio.origin}/settings/privacy?offer`);

	await page.goto(studio.origin);
	await page.getByRole("button", { name: "Sign out" }).click();
	await signIn(page);
	await expect(page.getByRole("heading", { name: "Verify your sign-in" })).toBeVisible();
	// Reloading forgets the half-finished sign-in and says so.
	await page.reload();
	await expect(page.getByRole("alert")).toContainText("Sign-in restarted");
	await signIn(page);
	await page.getByLabel("Authenticator or backup code").fill(codes[0]);
	await page.getByRole("button", { name: "Verify code" }).click();
	await expect(page.getByText("ada", { exact: true })).toBeVisible();
	await page.goto(`${studio.origin}/settings/security`);
	await expect(page.getByText("9 backup codes remaining")).toBeVisible();
});

test("backup codes whose answer comes behind a lock are shown after it", async ({
	page,
	start,
	studio,
}) => {
	await page.getByLabel("Current password").fill(password);
	await page.getByRole("button", { name: "Set up authenticator" }).click();
	const secret = await page.locator("code").innerText();
	const answered = Promise.withResolvers<void>();
	const locked = Promise.withResolvers<void>();
	await page.route("**/settings/security**", async (route) => {
		if (route.request().method() !== "POST") return route.fallback();
		const response = await route.fetch();
		answered.resolve();
		await locked.promise;
		await route.fulfill({ response });
	});
	await page.getByLabel("New authenticator code").fill(new TOTP({ secret }).generate());
	await page.getByRole("button", { name: "Confirm authenticator" }).click();
	await answered.promise;
	await studio.stop();
	await start({ port: new URL(studio.origin).port });
	await page.evaluate(() => dispatchEvent(new Event("focus")));
	await expect(page.getByRole("dialog", { name: "Siluet is locked" })).toBeVisible();
	await expect(page.getByRole("button", { name: "Confirm authenticator" })).toHaveCount(0);
	const received = page.waitForResponse((response) => response.request().method() === "POST");
	locked.resolve();
	await received;
	await reopen(page);
	const codes = page.getByRole("dialog", { name: "Save your backup codes" });
	await expect(codes.getByRole("listitem")).toHaveCount(10);
	await codes.getByRole("button", { name: "Done" }).click();
});

test("a browser that blocks its storage still reaches sign-in, which says why it cannot finish", async ({
	page,
	studio,
}) => {
	await page.addInitScript(() => {
		IDBFactory.prototype.open = () => {
			throw new DOMException("Denied.", "SecurityError");
		};
	});
	await page.goto(`${studio.origin}/gallery`);
	await expect(page).toHaveURL(`${studio.origin}/sign-in`);
	await signIn(page);
	await expect(page.getByRole("alert")).toContainText("This browser cannot keep a sign-in key");
	await expect(page).toHaveURL(`${studio.origin}/sign-in`);
});
