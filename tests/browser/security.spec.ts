import { expect, type Page } from "@playwright/test";
import { TOTP } from "otpauth";
import { fixtureKeys } from "../fixtures/driver";
import {
	claimStudio,
	copyRecoveryKey,
	enterStudio,
	password,
	reopen,
	signIn,
	test,
} from "./studio-test";

const next = "another sensible passphrase";

async function typeNewPassword(page: Page, secret = next) {
	await page.getByLabel("New password", { exact: true }).fill(secret);
	await page.getByLabel("New password again").fill(secret);
}
/** Give the recovery key on the page or in the dialog that asks for the password. */
async function forget(page: Page, words: string[]) {
	await page.getByRole("button", { name: "Forgot your password?" }).click();
	await page.getByRole("textbox", { name: "Recovery key" }).fill(words.join("\n"));
	await page.getByRole("button", { name: "Continue" }).click();
}

test("a new password signs the other browser out, and only it opens the studio afterwards", async ({
	page,
	browser,
	studio,
}) => {
	const { origin } = studio;
	const elsewhere = await browser.newContext();
	const second = await elsewhere.newPage();
	await enterStudio(second, studio);
	await page.goto(`${origin}/settings/security`);
	await page.getByRole("link", { name: "Change password" }).click();
	await expect(page).toHaveURL(`${origin}/settings/security/password`);
	const submit = page.getByRole("button", { name: "Change password" });
	await page.getByLabel("Current password").fill(password);
	await page.getByLabel("New password", { exact: true }).fill(next);
	await page.getByLabel("New password again").fill("something else entirely");
	await submit.click();
	// The browser keeps back two that differ.
	await expect(page.locator("input:invalid")).toHaveCount(1);
	await typeNewPassword(page, "too short");
	await submit.click();
	await expect(page.getByRole("alert")).toContainText("at least 15 characters");
	await typeNewPassword(page);
	await submit.click();
	await expect(page.getByText("Your password is changed.")).toBeVisible();
	await expect(second).toHaveURL(`${origin}/sign-in`, { timeout: 20_000 });
	await signIn(second);
	await expect(second.getByRole("alert")).toHaveText("Check your username and password.");
	await signIn(second, next);
	await expect(second).toHaveURL(`${origin}/`);
	await page.getByRole("link", { name: "Back to Security" }).click();
	await expect(page.getByRole("heading", { name: "Recovery key" })).toBeVisible();
	await elsewhere.close();
});

test("a forgotten password is replaced with the recovery key and a code", async ({
	page,
	start,
}) => {
	const studio = await start({ data: "unclaimed" });
	const words = await claimStudio(page, studio);
	await page.getByLabel("Current password").fill(password);
	await page.getByRole("button", { name: "Set up authenticator" }).click();
	const totp = new TOTP({ secret: await page.locator("code").innerText() });
	await page.getByLabel("New authenticator code").fill(totp.generate());
	await page.getByRole("button", { name: "Confirm authenticator" }).click();
	const dialog = page.getByRole("dialog", { name: "Save your backup codes" });
	await expect(dialog.getByRole("listitem")).toHaveCount(10);
	const codes = await dialog.getByRole("listitem").allInnerTexts();
	await dialog.getByRole("button", { name: "Done" }).click();
	await page.goto(studio.origin);
	await page.getByRole("button", { name: "Sign out" }).click();
	await expect(page).toHaveURL(`${studio.origin}/sign-in`);

	const alert = page.getByRole("alert");
	await forget(page, words.slice(1));
	await expect(alert).toContainText("not the 24 words");
	// What was typed is still there to be corrected.
	const field = page.getByRole("textbox", { name: "Recovery key" });
	await expect(field).toHaveValue(words.slice(1).join("\n"));
	await field.fill(codes[0]);
	await page.getByRole("button", { name: "Continue" }).click();
	await expect(alert).toContainText("This is a backup code");
	await field.fill(words.join(" "));
	await page.getByRole("button", { name: "Continue" }).click();
	const code = page.getByLabel("Authenticator or backup code");
	await code.fill(words.join(" "));
	await page.getByRole("button", { name: "Verify code" }).click();
	await expect(alert).toContainText("This looks like a recovery key");
	await code.fill(codes[0]);
	await page.getByRole("button", { name: "Verify code" }).click();
	await expect(page.getByLabel("Username", { exact: true })).toHaveValue("ada");
	await typeNewPassword(page);
	await page.getByRole("button", { name: "Save and sign in" }).click();
	await expect(page.getByText("ada", { exact: true })).toBeVisible();

	await page.getByRole("button", { name: "Sign out" }).click();
	await expect(page).toHaveURL(`${studio.origin}/sign-in`);
	await signIn(page, next);
	await expect(page.getByRole("heading", { name: "Verify your sign-in" })).toBeVisible();
});

test("a locked tab gets a new recovery key's owner back in, with the draft", async ({
	page,
	start,
	studio,
}) => {
	const { origin } = studio;
	async function askForWords() {
		await page.getByRole("link", { name: "New recovery key" }).click();
		await expect(page).toHaveURL(`${origin}/settings/security/recovery-key`);
		await page.getByLabel("Current password").fill(password);
		await page.getByRole("button", { name: "Show 24 new words" }).click();
	}
	await page.goto(`${origin}/settings/security`);
	await askForWords();
	await page.getByRole("button", { name: "Keep the earlier key" }).click();
	await expect(page).toHaveURL(`${origin}/settings/security`);
	await askForWords();
	const words = await copyRecoveryKey(page, "Use this recovery key");
	await expect(page.getByText("Your new recovery key works from now on")).toBeVisible();

	await page.getByRole("link", { name: "Providers" }).click();
	await page.getByLabel("API key").fill(fixtureKeys.valid);
	await page.getByRole("button", { name: "Connect" }).click();
	await expect(page.getByText("Connected", { exact: true })).toBeVisible();
	await page.getByRole("link", { name: "Image Studio" }).click();
	await page.getByRole("combobox", { name: "Model" }).fill("sketch");
	await page.getByRole("option", { name: "Sketch 1" }).click();
	const prompt = page.getByLabel("Prompt", { exact: true });
	await prompt.fill("A draft to keep");
	await studio.stop();
	const again = await start({ port: new URL(origin).port });
	const dialog = page.getByRole("dialog", { name: "Siluet is locked" });
	await page.evaluate(() => dispatchEvent(new Event("focus")));
	await expect(dialog).toContainText("Your draft is still here.");
	await forget(page, words);
	await typeNewPassword(page);
	await page.getByRole("button", { name: "Save and sign in" }).click();
	await expect(prompt).toHaveValue("A draft to keep");
	await again.stop();
	await start({ port: new URL(origin).port });
	await reopen(page, next);
	await expect(prompt).toHaveValue("A draft to keep");
});

/** Let the studio make the change that the next signed or form request asks for, and hold its answer. */
async function holdAnswer(page: Page, path: string) {
	const made = Promise.withResolvers<void>();
	const wanted = Promise.withResolvers<"answer" | "loss">();
	await page.route(
		({ pathname }) => pathname === path,
		async (route) => {
			if (route.request().method() !== "POST") return route.fallback();
			const response = await route.fetch();
			made.resolve();
			if ((await wanted.promise) === "loss") await route.abort();
			else await route.fulfill({ response });
		},
	);
	return { made: made.promise, end: wanted.resolve };
}

test("a lock between a change and its answer says which password or recovery key counts @routes", async ({
	page,
	start,
	studio,
}) => {
	const { origin } = studio;
	const lock = page.getByRole("dialog", { name: "Siluet is locked" });
	const notice = () => page.evaluate(() => dispatchEvent(new Event("focus")));
	await page.goto(`${origin}/settings/security/password`);
	await page.getByLabel("Current password").fill(password);
	await typeNewPassword(page);
	const changing = await holdAnswer(page, "/settings/security/password");
	await page.getByRole("button", { name: "Change password" }).click();
	await changing.made;
	await studio.stop();
	const again = await start({ port: new URL(origin).port });
	await notice();
	await expect(lock).toContainText("Your password may have changed just now.");
	changing.end("answer");
	await expect(lock).toContainText("Your password is changed. Use the new one.");
	await reopen(page, next);
	await expect(page.getByText("Your password is changed.")).toBeVisible();
	await page.unrouteAll();

	// Without a lock the page says it, and a later one need not.
	await page.goto(`${origin}/settings/security/password`);
	await page.route("**/settings/security/password", (route) => route.abort());
	await page.getByLabel("Current password").fill(next);
	await typeNewPassword(page);
	await page.getByRole("button", { name: "Change password" }).click();
	await expect(page.getByText("Your password may have changed just now.")).toBeVisible();
	await page.unrouteAll();
	await page.getByRole("link", { name: "Back to Security" }).click();
	await expect(page.getByRole("heading", { name: "Recovery key" })).toBeVisible();
	await again.stop();
	const third = await start({ port: new URL(origin).port });
	await notice();
	await expect(lock).toBeVisible();
	await expect(lock).not.toContainText("may have changed");
	await reopen(page, next);

	await page.goto(`${origin}/settings/security/recovery-key`);
	await page.getByLabel("Current password").fill(next);
	await page.getByRole("button", { name: "Show 24 new words" }).click();
	const confirming = await holdAnswer(page, "/settings/security/recovery-key");
	const words = await copyRecoveryKey(page, "Use this recovery key");
	await confirming.made;
	confirming.end("loss");
	await expect(page.getByText("Your recovery key may have changed just now.")).toBeVisible();
	await page.unrouteAll();
	await page.getByRole("button", { name: "Keep the earlier key" }).click();
	await expect(page.getByText("Your new recovery key is in use already")).toBeVisible();
	await third.stop();
	await start({ port: new URL(origin).port });
	await notice();
	await expect(lock).toContainText("Keep the new one and the earlier one");
	// Here the new one counts.
	await page.unrouteAll();
	await forget(page, words);
	await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
});

test("a recovery whose last answer is lost sends the owner to sign in with the new password", async ({
	page,
	start,
}) => {
	const studio = await start({ data: "unclaimed" });
	const words = await claimStudio(page, studio);
	await page.goto(studio.origin);
	await page.getByRole("button", { name: "Sign out" }).click();
	await expect(page).toHaveURL(`${studio.origin}/sign-in`);
	await forget(page, words);
	await typeNewPassword(page);
	const recovering = await holdAnswer(page, "/owner/recover-password");
	await page.getByRole("button", { name: "Save and sign in" }).click();
	await recovering.made;
	await studio.stop();
	recovering.end("loss");
	await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
	await page.unrouteAll();
	await start({ data: "unclaimed", port: new URL(studio.origin).port });
	await page.getByRole("button", { name: "Retry" }).click();
	await expect(page.getByRole("alert")).toContainText("Your new password may work already.");
	await signIn(page, next);
	await expect(page).toHaveURL(`${studio.origin}/`);
});
