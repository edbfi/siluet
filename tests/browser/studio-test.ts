import { appendFile, copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type BrowserContext, test as base, expect, type Page } from "@playwright/test";
import { type BuiltStudio, startStudio } from "./built-studio";
import { createFirstStudio } from "./first-studio";
import { type Outside, openOutside } from "./outside";

export const password = "a sensible local passphrase";

/** Set up a fresh studio through its own page. */
export async function claimStudio(page: Page, studio: BuiltStudio) {
	await page.goto(studio.origin);
	await expect(page).toHaveURL(`${studio.origin}/setup`);
	await page.getByLabel("Claim token").fill(await studio.claimToken());
	await page.getByLabel("Username", { exact: true }).fill("ada");
	await page.getByLabel("Password", { exact: true }).fill(password);
	await page.getByRole("button", { name: "Claim studio" }).click();
	await expect(page).toHaveURL(`${studio.origin}/settings/security?offer`);
}

export async function signIn(page: Page) {
	await page.getByLabel("Username", { exact: true }).fill("ada");
	await page.getByLabel("Password", { exact: true }).fill(password);
	await page.getByRole("button", { name: "Sign in" }).click();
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

type Start = (options?: { port?: string; host?: string }) => Promise<BuiltStudio>;

/**
 * Every browser test fails on a Content Security Policy violation in any page it opens, so the
 * journeys prove that the built pages work under the studio's policy.
 */
export const test = base.extend<{
	cspViolations: string[];
	/** Files to attach, beside the studio's `data`. */
	folder: string;
	/** The provider and its files, which the test answers for. */
	outside: Outside;
	/** Start, or start again, the test build on one data directory. */
	start: Start;
	/** A running studio whose owner is signed in on `page`. */
	studio: BuiltStudio;
}>({
	// biome-ignore lint/correctness/noEmptyPattern: Playwright reads the fixtures from this pattern.
	folder: async ({}, use) => {
		const folder = await mkdtemp(join(tmpdir(), "siluet-journey-"));
		await copyFile("tests/fixtures/tide-study.webp", join(folder, "tide.webp"));
		await createClip(join(folder, "tide.webm"));
		await writeFile(join(folder, "tide.svg"), '<svg xmlns="http://www.w3.org/2000/svg"/>');
		await createFirstStudio(join(folder, "data"), folder);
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
			await use(async ({ port, host = "127.0.0.1" } = {}) => {
				const studio = await startStudio(join(folder, "data"), {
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
		await claimStudio(page, studio);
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
