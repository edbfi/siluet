import { appendFile, copyFile, cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type BrowserContext, test as base, expect, type Page } from "@playwright/test";
import { fixtureKeys } from "../fixtures/driver";
import { type BuiltStudio, startStudio } from "./built-studio";
import { createFirstStudio, createUnclaimedStudio, login } from "./first-studio";
import { type Outside, openOutside } from "./outside";

export const { password } = login;

/** Set up a fresh studio through its own pages, and answer its recovery key. */
export async function claimStudio(page: Page, studio: BuiltStudio) {
	await page.goto(studio.origin);
	await expect(page).toHaveURL(`${studio.origin}/setup`);
	await page.getByLabel("Claim token").fill(await studio.claimToken());
	await page.getByLabel("Username", { exact: true }).fill("ada");
	await page.getByLabel("Password", { exact: true }).fill(password);
	await page.getByRole("button", { name: "Claim studio" }).click();
	const words = await copyRecoveryKey(page, "Open my studio");
	await expect(page).toHaveURL(`${studio.origin}/settings/security?offer`);
	return words;
}

/** Take down the recovery key that the page shows, and give the two words that it asks for. */
export async function copyRecoveryKey(page: Page, submit: string) {
	const items = page.getByRole("list", { name: "Recovery key" }).getByRole("listitem");
	await expect(items).toHaveCount(24);
	const words = (await items.allInnerTexts()).map((item) => item.replace(/[^a-z]/g, ""));
	await page.getByRole("button", { name: "I have saved them" }).click();
	await expect(page.getByLabel(/^Word /)).toHaveCount(2);
	for (const field of await page.getByLabel(/^Word /).all()) {
		const position = Number(/\d+/.exec((await field.locator("..").innerText()) ?? "")?.[0]);
		await field.fill(words[position - 1]);
	}
	await page.getByRole("button", { name: submit }).click();
	return words;
}

/** Fill in the sign-in form that the page shows. */
export async function signIn(page: Page, secret = password) {
	await page.getByLabel("Username", { exact: true }).fill(login.username);
	await page.getByLabel("Password", { exact: true }).fill(secret);
	await page.getByRole("button", { name: "Sign in" }).click();
}
/** Open a studio that has an owner. */
export async function enterStudio(page: Page, studio: BuiltStudio) {
	await page.goto(studio.origin);
	await expect(page).toHaveURL(`${studio.origin}/sign-in`);
	await signIn(page);
	await expect(page).toHaveURL(`${studio.origin}/`);
}
/** Give the password in the dialog of a tab that stayed open. */
export async function reopen(page: Page, secret = password, name = "Siluet is locked") {
	const dialog = page.getByRole("dialog", { name });
	// An idle tab asks every 15 seconds, and at once when its owner comes back to it.
	await page.evaluate(() => dispatchEvent(new Event("focus")));
	await expect(dialog.getByLabel("Username")).toHaveValue(login.username);
	await dialog.getByLabel("Password").fill(secret);
	await dialog.getByRole("button", { name: "Sign in" }).click();
	await expect(dialog).toHaveCount(0);
}

/** Send a video that the provider goes on with until the test finishes it. */
export async function sendVideo(page: Page, { origin }: BuiltStudio, outside: Outside) {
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
}

/** What Gallery calls the button of a file, which its prompt can precede. */
export const tileName = (name: string) => new RegExp(`^Open (.+, )?${RegExp.escape(name)}$`);

/** Open one saved file in Gallery. */
export async function openFile(page: Page, studio: BuiltStudio, name: string) {
	await page.goto(`${studio.origin}/gallery`);
	await page.getByRole("button", { name: tileName(name) }).click();
	await expect(page.getByRole("dialog")).toBeVisible();
}

/** A clip longer than one ranged reply: its own bytes, then padding that players skip. */
async function createClip(path: string) {
	await copyFile("tests/fixtures/tide-loop.webm", path);
	const padding = new Uint8Array(5 * 1024 * 1024);
	padding[0] = 0xec; // An EBML Void element, with its length in the next eight bytes.
	new DataView(padding.buffer).setBigUint64(1, 0x0100000000000000n | BigInt(padding.length - 9));
	await appendFile(path, padding);
}

type Start = (options?: {
	port?: string;
	host?: string;
	/** The data directory in the test's folder. */
	data?: "data" | "unclaimed";
}) => Promise<BuiltStudio>;

/**
 * Every browser test fails on a Content Security Policy violation in any page it opens, so the
 * journeys prove that the built pages work under the studio's policy.
 */
export const test = base.extend<
	{
		cspViolations: string[];
		/** Files to attach, beside the studio's `data` and one that is `unclaimed`. */
		folder: string;
		/** The provider and its files, which the test answers for. */
		outside: Outside;
		/** Start, or start again, the test build on one data directory. */
		start: Start;
		/** A running studio whose owner is signed in on `page`. */
		studio: BuiltStudio;
	},
	{ firstStudio: string }
>({
	/**
	 * In WebKit, `page.route` misses every request once a service worker controls the page. So a test that
	 * holds back requests has `@routes` in its title, and goes without the worker there.
	 */
	serviceWorkers: ({ browserName }, use, { tags }) =>
		use(browserName === "webkit" && tags.includes("@routes") ? "block" : "allow"),
	/** Made once, since a claim takes as long as a password should. Every test gets a copy. */
	firstStudio: [
		// biome-ignore lint/correctness/noEmptyPattern: Playwright reads the fixtures from this pattern.
		async ({}, use) => {
			const folder = await mkdtemp(join(tmpdir(), "siluet-first-"));
			await copyFile("tests/fixtures/tide-study.webp", join(folder, "tide.webp"));
			await createClip(join(folder, "tide.webm"));
			await writeFile(join(folder, "tide.svg"), '<svg xmlns="http://www.w3.org/2000/svg"/>');
			await createFirstStudio(join(folder, "data"), folder);
			await createUnclaimedStudio(join(folder, "unclaimed"));
			await use(folder);
			await rm(folder, { recursive: true, force: true });
		},
		{ scope: "worker" },
	],
	folder: async ({ firstStudio }, use) => {
		const folder = await mkdtemp(join(tmpdir(), "siluet-journey-"));
		await cp(firstStudio, folder, { recursive: true });
		await use(folder);
		await rm(folder, { recursive: true, force: true });
	},
	// biome-ignore lint/correctness/noEmptyPattern: Playwright reads the fixtures from this pattern.
	outside: async ({}, use) => {
		const outside = openOutside();
		await use(outside);
		await outside.close();
	},
	start: async ({ folder, outside }, use) => {
		const running = new Set<BuiltStudio>();
		try {
			await use(async ({ port, host = "127.0.0.1", data = "data" } = {}) => {
				const studio = await startStudio(join(folder, data), {
					build: resolve("tests/browser/build"),
					port,
					env: { SILUET_TEST_OUTSIDE: String(outside.port), SILUET_SERVER_HOST: host },
				});
				running.add(studio);
				return {
					...studio,
					async stop() {
						running.delete(studio);
						await studio.stop();
					},
				};
			});
		} finally {
			for (const studio of running) await studio.stop();
		}
	},
	studio: async ({ page, start }, use) => {
		const studio = await start();
		// Home makes the previews of videos, which the journeys expect to be missing at first.
		const posters = "**/media/*/poster";
		await page.route(posters, (route) => route.abort());
		await enterStudio(page, studio);
		await page.goto(`${studio.origin}/settings/security?offer`);
		await page.unroute(posters);
		await use(studio);
	},
	cspViolations: [
		async ({ browser, context }, use) => {
			const violations: string[] = [];
			const watched = new WeakSet<BrowserContext>();
			const watch = (target: BrowserContext) => {
				if (watched.has(target)) return;
				watched.add(target);
				target.on("console", (message) => {
					if (/Content Security Policy/i.test(message.text())) violations.push(message.text());
				});
			};
			watch(context);
			const { newContext, newPage } = browser;
			browser.newContext = async (...options) => {
				const created = await newContext.apply(browser, options);
				watch(created);
				return created;
			};
			browser.newPage = async (...options) => {
				const created = await newPage.apply(browser, options);
				watch(created.context());
				return created;
			};
			try {
				await use(violations);
			} finally {
				browser.newContext = newContext;
				browser.newPage = newPage;
			}
			expect(violations).toEqual([]);
		},
		{ auto: true },
	],
});
