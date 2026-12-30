import { expect } from "@playwright/test";
import { TOTP } from "otpauth";
import { password, signIn, test } from "./studio-test";

test("the owner stays signed in through reloads and restarts, until signing out everywhere", async ({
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
	await page.reload();
	await expect(page.getByText("ada", { exact: true })).toBeVisible();

	await page.getByRole("button", { name: "Sign out" }).click();
	await expect(page).toHaveURL(`${origin}/sign-in`);
	await expect(other).toHaveURL(`${origin}/sign-in`);
	await page.goto(`${origin}/settings/security`);
	await expect(page).toHaveURL(`${origin}/sign-in`);
	expect((await page.request.get(`${origin}/setup`)).status()).toBe(404);

	await page.getByLabel("Username", { exact: true }).fill("ada");
	await page.getByLabel("Password", { exact: true }).fill("not the passphrase at all");
	await page.getByRole("button", { name: "Sign in" }).click();
	await expect(page.getByRole("alert")).toHaveText("Check your username and password.");
	await signIn(page);
	await expect(page.getByText("ada", { exact: true })).toBeVisible();
	// The other tab notices and joins.
	await expect(other).toHaveURL(`${origin}/`);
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

	const dialog = page.getByRole("dialog", { name: "Save your recovery codes" });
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
	await page.getByLabel("Authenticator or recovery code").fill(codes[0]);
	await page.getByRole("button", { name: "Verify code" }).click();
	await expect(page.getByText("ada", { exact: true })).toBeVisible();
	await page.goto(`${studio.origin}/settings/security`);
	await expect(page.getByText("9 recovery codes remaining")).toBeVisible();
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
