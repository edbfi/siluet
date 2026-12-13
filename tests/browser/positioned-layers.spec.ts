import { createHash } from "node:crypto";
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import sharp from "sharp";
import { poyoLayerKey } from "../../src/lib/shared/gallery/positioned-layers";
import { bundledPricingHome } from "../fixtures/derived-pricing";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import {
	layerNameSentinel,
	layerTextSentinel,
	linkSentinel,
	positionedFixtures,
	positionedImages,
	sourceLink,
} from "../fixtures/positioned-layers";
import { providerFixtureKeys } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { claimOwner, ownerRequest, signInOwner } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

const buildRoot = process.env.SILUET_POSITIONED_FIXTURE_BUILD;
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");

for (const local of [false, true]) {
	test(`positioned ${local ? "local base-only" : "linked layered"} item saves and downloads original bytes offline`, async ({
		page,
		browser,
		browserName,
	}) => {
		test.skip(!buildRoot, "Requires the isolated positioned-layer fixture build.");
		test.setTimeout(55_000);
		page.setDefaultTimeout(10_000);
		const directory = await createOwnerDirectory("siluet-positioned-");
		const password = crypto.randomUUID();
		const bytes = await positionedImages();
		const count = local ? 1 : 3;
		const baseFormat = local ? "jpeg" : "png";
		if (local) bytes[0] = await sharp(bytes[0]).jpeg().toBuffer();
		const fixture = positionedFixtures(bytes, count, baseFormat);
		const cacheHome = await bundledPricingHome();
		const env = { ...fixture.env, XDG_CACHE_HOME: cacheHome };
		let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
		try {
			studio = await startStudio(directory, "0", false, env, buildRoot);
			const { origin, port } = studio.origin;
			const external: string[] = [];
			await page.route("https://**", async (route) => {
				external.push(new URL(route.request().url()).hostname);
				await route.abort();
			});
			await page.setViewportSize({ width: 320, height: 830 });
			await claimOwner(page, studio, password);
			await ownerRequest(page).post(`${origin}/settings/providers/poyo?/connect`, {
				headers: { origin, accept: "text/html" },
				form: { provider: "poyo", key: providerFixtureKeys.poyo },
			});
			await page.goto(`${origin}/image`);
			await page.getByLabel("Model", { exact: true }).selectOption(`poyo:${poyoLayerKey.model}`);
			await expect(page.getByText("Decompose image", { exact: true }).first()).toBeVisible();
			let sentSource = sourceLink;
			if (local) {
				const file = await sharp({
					create: { width: 512, height: 512, channels: 3, background: "#124523" },
				})
					.png()
					.toBuffer();
				await page
					.locator("input[type=file]")
					.setInputFiles({ name: "positioned-input.png", mimeType: "image/png", buffer: file });
				await expect(page.locator("input[type=file]")).toHaveAccessibleDescription(
					/Cleaned copy ready/,
				);
				await page.getByLabel("Output format", { exact: true }).selectOption(baseFormat);
				sentSource = fixture.hosted;
			} else {
				await page.getByText("Use a URL", { exact: true }).press("Enter");
				const field = page.getByRole("textbox", { name: /url|link/i });
				await field.fill(sourceLink);
				await field.press("Enter");
				await page.getByRole("spinbutton", { name: "Maximum images" }).fill("3");
				await page.getByRole("checkbox", { name: "Recognize text" }).check();
			}
			const review = page.getByRole("region", { name: "Review request", exact: true });
			const price = review.locator("[data-studio-price]");
			const maximum = `At most ${local ? "15.6" : "22.6"} Poyo.ai credits per request`;
			await expect(price).toContainText(maximum);
			await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
			await expect(review.getByText(/up to 80 MiB, 20 megapixels/)).toBeVisible();
			await expect(review.getByText(/includes the base image/)).toBeVisible();
			await expect(review).not.toContainText(linkSentinel);
			expect(
				fixture.requests.filter(({ path }) => path === "/poyo/upload" || path === "/poyo/submit"),
			).toEqual([]);
			const queue = review.getByRole("button", { name: "Queue 1 request" });
			await expect(queue).toBeEnabled();
			await expect(price).toContainText(maximum);
			await expect(price.getByText(/^Rates dated/)).toBeVisible();
			await expect(price.locator("[data-studio-images-price]")).toHaveText(
				`${local ? 2 : 3} images × 7 Poyo.ai credits + 1 reference × 1.6 Poyo.ai credits`,
			);
			await expect(review.getByRole("checkbox", { name: /unknown cost/ })).toHaveCount(0);
			await queue.press("Enter");
			await viewQueuedJob(page);
			const saved = page.getByRole("link", { name: "Open saved image", exact: true });
			await expect(saved).toBeVisible({ timeout: 25_000 });
			const billing = page.locator('dl[aria-label="Billing"]');
			await expect(billing).toContainText(`At most ${local ? "15.6" : "22.6"} Poyo.ai credits`);
			await expect(billing).toContainText(
				`${local ? "8.6" : "22.6"} Poyo.ai credits. Settlement unverified.`,
			);
			if (local) await expect(page.getByText("No layers returned", { exact: true })).toBeVisible();
			expect(fixture.submissions).toEqual([
				{
					model: poyoLayerKey.model,
					input: {
						resolution: "2K",
						output_format: baseFormat,
						text_recognition: !local,
						max_images: local ? 2 : 3,
						enable_safety_checker: false,
						image_urls: [sentSource],
					},
				},
			]);
			expect(fixture.uploads).toHaveLength(local ? 1 : 0);
			expect(external).toEqual([]);
			expect(fixture.requests.filter(({ path }) => /fixture-source|unexpected/.test(path))).toEqual(
				[],
			);
			expect(
				fixture.requests
					.filter(({ path }) => path.startsWith("/result/"))
					.every(({ key }) => key === null),
			).toBe(true);
			if (!local) {
				const names = (await readdir(directory)).filter((name) =>
					name.startsWith("gallery-layer-"),
				);
				const missing = names.find((name) => name.endsWith("-2"));
				if (!missing) throw new Error("Missing fixture layer file.");
				await rm(join(directory, missing));
				await page.reload();
				const reads = () => fixture.requests.filter(({ path }) => path.startsWith("/poyo/status/"));
				const downloads = () => fixture.requests.filter(({ path }) => path.startsWith("/result/"));
				const before = { reads: reads().length, downloads: downloads().length };
				await page.getByRole("button", { name: "Download again", exact: true }).press("Enter");
				await expect(saved).toBeVisible({ timeout: 20_000 });
				expect(reads()).toHaveLength(before.reads + 1);
				expect(downloads()).toHaveLength(before.downloads + count);
				expect(fixture.submissions).toHaveLength(1);
			}
			await studio.stop();
			studio = undefined;
			await fixture.stop();
			studio = await startStudio(directory, port, false, env, buildRoot);
			const clean = await browser.newContext({ viewport: { width: 320, height: 830 } });
			try {
				const offline = await clean.newPage();
				await signInOwner(offline, origin, password);
				await offline.goto(`${origin}/gallery`);
				await expect(
					offline.getByText(local ? "No layers returned" : "2 layers", { exact: true }),
				).toBeVisible();
				await offline.getByRole("link", { name: /Image decomposition/ }).press("Enter");
				const list = offline.getByRole("list", { name: "Layers in stack order" });
				const expected = ["Base image", "Layer 1", layerNameSentinel].slice(0, count);
				await expect(list.getByRole("link")).toHaveText(expected);
				for (const [index, label] of expected.entries()) {
					const row = list.getByRole("link", { name: label, exact: true });
					if (index) await row.press("Enter");
					await expect(row).toHaveAttribute("aria-current", "page");
					if (index) {
						const base = offline.getByRole("img", { name: "Decomposition base" });
						const layer = offline.getByRole("img", { name: label });
						const canvas = await base.boundingBox();
						const overlay = await layer.boundingBox();
						if (!canvas || !overlay) throw new Error("Missing positioned preview dimensions.");
						expect(overlay.width / canvas.width).toBeCloseTo(0.5);
						expect(overlay.height / canvas.height).toBeCloseTo(0.5);
						expect((overlay.x - canvas.x) / canvas.width).toBeCloseTo(
							(index === 1 ? 30 : 100) / 240,
						);
						expect((overlay.y - canvas.y) / canvas.height).toBeCloseTo(
							(index === 1 ? 20 : 60) / 160,
						);
						await expect(layer).toHaveAttribute("src", /^blob:/);
						// Playwright injects an inline stylesheet before every WebKit screenshot.
						// Check stacking directly there and sample the composited pixels on the other engines.
						if (browserName === "webkit") {
							expect(
								await layer.evaluate(async (element: HTMLImageElement) => {
									await element.decode();
									const { x, y, width, height } = element.getBoundingClientRect();
									return document.elementFromPoint(x + width / 2, y + height / 2) === element;
								}),
							).toBe(true);
						} else {
							const rendered = await sharp(await base.screenshot())
								.raw()
								.toBuffer({ resolveWithObject: true });
							const pixel = (x: number, y: number) => {
								const start = (y * rendered.info.width + x) * rendered.info.channels;
								return [...rendered.data.subarray(start, start + 3)];
							};
							expect(pixel(5, 5)).toEqual([18, 52, 86]);
							const [red, green] = pixel(120, 80);
							expect(index === 1 ? green : red).toBeGreaterThan(140);
						}
					}
					const preview = offline.getByRole("img", { name: index ? label : "Decomposition base" });
					await expect(preview).toHaveAttribute("src", /^blob:/);
					const download = offline.waitForEvent("download", { timeout: 10_000 });
					await offline
						.getByRole("link", { name: index ? `Download layer ${index}` : "Download base image" })
						.press("Enter");
					const saved = await download;
					const file = await saved.path();
					if (!file) throw new Error("Missing download.");
					expect(digest(await readFile(file))).toBe(digest(bytes[index]));
					expect(saved.suggestedFilename()).toMatch(
						index ? /-layer-0[12]\.png$/ : local ? /-base\.jpg$/ : /-base\.png$/,
					);
				}
				if (!local) {
					await offline.getByText("Recognized text", { exact: true }).click();
					await expect(offline.getByText(layerTextSentinel, { exact: true })).toBeVisible();
				}
				expect(
					await offline.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
				).toBe(true);
				await offline.getByRole("link", { name: "Remove from Gallery" }).press("Enter");
				await offline.getByRole("button", { name: "Remove from Gallery" }).press("Enter");
				await expect(offline.getByText("No saved media yet.", { exact: false })).toBeVisible();
			} finally {
				await clean.close();
			}
			for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
				if (!entry.isFile()) continue;
				const file = await readFile(join(entry.parentPath, entry.name));
				for (const marker of [
					layerTextSentinel,
					layerNameSentinel,
					linkSentinel,
					providerFixtureKeys.poyo,
				])
					expect(file.includes(Buffer.from(marker))).toBe(false);
			}
		} finally {
			await studio?.stop();
			await fixture.stop();
			await rm(cacheHome, { recursive: true, force: true });
			await rm(directory, { recursive: true, force: true });
		}
	});
}
