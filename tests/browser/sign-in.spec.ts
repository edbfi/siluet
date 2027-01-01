import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { TOTP } from "otpauth";
import { claimStudio, enterStudio, password, reopen, sendVideo, signIn, test } from "./studio-test";

test("a new studio is claimed, shows its recovery key until it was copied, and opens", async ({
	page,
	start,
	browserName,
}) => {
	const studio = await start({ data: "unclaimed" });
	const { origin } = studio;
	const claim = page.waitForRequest(`${origin}/owner/claim`);
	await claimStudio(page, studio);
	// Of these browsers, only Chromium has ML-DSA.
	const algorithm = browserName === "chromium" ? "ML-DSA-87" : "P-256";
	expect((await claim).postDataJSON().algorithm).toBe(algorithm);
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
	// Home saves a preview of the video, which would meet the lock before "Sign out" does.
	const preview = () => page.evaluate(async () => (await fetch("/media/tide.webm.preview")).status);
	await expect.poll(preview, { timeout: 15_000 }).toBe(200);
	const other = await context.newPage();
	await other.goto(`${origin}/gallery`);
	await expect(other.getByRole("heading", { name: "Gallery" })).toBeVisible();

	await studio.stop();
	const again = await start({ port: new URL(origin).port });
	expect(again.origin).toBe(origin);
	// It meets the lock, and must not go on once the owner is back. A real click would first show the tab,
	// which then notices the lock by itself.
	await page.getByRole("button", { name: "Sign out" }).dispatchEvent("click");
	await expect(page.getByRole("dialog", { name: "Siluet is locked" })).toBeVisible();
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

test("signing out with a running job saves its file, and only then locks", async ({
	page,
	studio,
	folder,
	outside,
}) => {
	const { origin } = studio;
	await sendVideo(page, studio, outside);
	await page.getByRole("link", { name: "Studio home" }).click();
	const unfinished = page.getByRole("region", { name: "Unfinished jobs" });
	await expect(unfinished.getByText("Running")).toBeVisible();
	await page.getByRole("button", { name: "Sign out" }).click();
	const dialog = page.getByRole("alertdialog", { name: "Sign out?" });
	await expect(dialog).toContainText(
		"1 job is running. Siluet tries to finish it, then locks, after 1 hour at the latest. Lock now does not wait for it.",
	);
	await dialog.getByRole("button", { name: "Sign out" }).click();
	await expect(page).toHaveURL(`${origin}/sign-in`);
	const locked = studio.locked();
	outside.finish("task-1", [await readFile(join(folder, "tide.webm"))]);
	await locked;

	await signIn(page);
	const recent = page.getByRole("region", { name: "Recent work" });
	await expect(recent.getByRole("link", { name: /^Open A harbor at dawn, / })).toBeVisible();
	await expect(unfinished).toHaveCount(0);
	expect(outside.submissions).toHaveLength(1);
});

test("a studio that nobody uses finishes its job, then locks, and keeps the draft", async ({
	page,
	studio,
	folder,
	outside,
}) => {
	await page.goto(`${studio.origin}/settings/security`);
	const lockAfter = page.getByRole("combobox", { name: "Lock after" });
	await expect(lockAfter).toHaveValue("60");
	await lockAfter.selectOption("15 minutes");
	await expect(page.getByText("Saved.")).toBeVisible();
	await page.reload();
	await expect(lockAfter).toHaveValue("15");

	await sendVideo(page, studio, outside);
	const prompt = page.getByLabel("Prompt", { exact: true });
	await prompt.fill("A draft to keep");
	outside.clock.ahead += 15 * 60_000;
	// The tab learns it from its own refresh.
	const finishing = "Siluet is finishing your jobs";
	const dialog = page.getByRole("dialog", { name: finishing });
	await expect(dialog).toContainText("Your draft is still here.");
	// Siluet locks as soon as nothing is left, so the file waits for the owner.
	const file = Promise.withResolvers<Uint8Array>();
	outside.finish("task-1", [file.promise]);
	await reopen(page, password, finishing);
	await expect(prompt).toHaveValue("A draft to keep");
	file.resolve(await readFile(join(folder, "tide.webm")));
	await expect(page.getByLabel(/^2.+ 1\.webm$/)).toBeVisible();

	const locked = studio.locked();
	outside.clock.ahead += 15 * 60_000;
	await locked;
	await reopen(page);
	await expect(prompt).toHaveValue("A draft to keep");
});

test("Lock now locks every browser at once, and the password is enough to go on", async ({
	page,
	browser,
	studio,
	outside,
}) => {
	const elsewhere = await browser.newContext();
	const second = await elsewhere.newPage();
	await enterStudio(second, studio);
	await sendVideo(page, studio, outside);
	await page.getByRole("link", { name: "Studio home" }).click();
	await page.getByRole("button", { name: "Sign out" }).click();
	const dialog = page.getByRole("alertdialog", { name: "Sign out?" });
	await expect(dialog).toContainText("Lock now locks it there as well.");
	const locked = studio.locked();
	await dialog.getByRole("button", { name: "Lock now" }).click();
	await locked;
	await reopen(page);
	await expect(page.getByRole("region", { name: "Unfinished jobs" })).toBeVisible();
	await reopen(second);
	await expect(second.getByText("ada", { exact: true })).toBeVisible();
	await elsewhere.close();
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

test("backup codes whose answer comes behind a lock are shown after it @routes", async ({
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

test("a browser that loses ML-DSA signs in with P-256 and upgrades when support returns", async ({
	page,
	context,
	studio,
	outside,
	browserName,
}) => {
	test.skip(browserName !== "chromium", "Only Chromium has ML-DSA.");
	const { origin } = studio;
	await page.addInitScript(() => {
		for (const step of ["generateKey", "sign"] as const) {
			const real = SubtleCrypto.prototype[step] as (...given: unknown[]) => Promise<never>;
			SubtleCrypto.prototype[step] = async function (this: SubtleCrypto, ...given: unknown[]) {
				if ((given[0] as Algorithm).name === "ML-DSA-87")
					throw new DOMException("Unrecognized name.", "NotSupportedError");
				return real.apply(this, given);
			};
		}
	});
	await page.goto(`${origin}/gallery`);
	await expect(page).toHaveURL(`${origin}/sign-in`);
	const signedIn = page.waitForRequest(`${origin}/owner/sign-in`);
	await signIn(page);
	const { algorithm, key } = (await signedIn).postDataJSON();
	expect(algorithm).toBe("P-256");
	await expect(page).toHaveURL(`${origin}/`);
	await page.reload();
	await expect(page.getByText("ada", { exact: true })).toBeVisible();
	await page.close();

	// A fresh tab has ML-DSA again and shares the stored P-256 key.
	const restored = await context.newPage();
	const resumedKey = async () => {
		const response = await restored.waitForResponse(`${origin}/owner/resume`);
		expect(response.status()).toBe(200);
		const { algorithm, key } = response.request().postDataJSON();
		return { algorithm, key };
	};
	const security = restored.getByRole("link", { name: "Change password" });
	const [joined] = await Promise.all([resumedKey(), restored.goto(`${origin}/settings/security`)]);
	expect(joined).toEqual({ algorithm, key });
	await expect(security).toBeVisible();

	// Reopening keeps a live session, so let it expire without signing out and forgetting the key.
	const locked = studio.locked();
	outside.clock.ahead += 8 * 86_400_000;
	await locked;
	const reopened = restored.waitForRequest(`${origin}/owner/reopen`);
	await reopen(restored);
	const { algorithm: next, key: upgraded, replaces } = (await reopened).postDataJSON();
	expect(replaces?.algorithm).toBe(algorithm);
	expect(replaces?.key).toBe(key);
	expect(next).toBe("ML-DSA-87");

	const [resumed] = await Promise.all([resumedKey(), restored.reload()]);
	expect(resumed).toEqual({ algorithm: next, key: upgraded });
	await expect(security).toBeVisible();
});
