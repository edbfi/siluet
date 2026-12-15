import { readFile, rm } from "node:fs/promises";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page } from "@playwright/test";
import {
	wanAck,
	wanDelivery,
	wanImages,
	wanPaths,
	wanPrompt,
	wanRows,
	wanStatus,
	wanTask,
} from "../../src/lib/server/providers/poyo/wan-image-sets.fixture";
import { bundledPricingHome } from "../fixtures/derived-pricing";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

/** A member's download: Firefox opens its WebP save in a tab, with no download event. */
async function download(page: Page, name: string, webp: boolean, browserName: string) {
	const link = page.getByRole("link", { name });
	if (webp && browserName === "firefox") {
		await link.focus();
		const [tab] = await Promise.all([
			page.context().waitForEvent("page"),
			page.keyboard.press("Enter"),
		]);
		await tab.waitForURL(/^file:/);
		const path = fileURLToPath(tab.url());
		await tab.close();
		const saved = { name: basename(path), bytes: await readFile(path) };
		await rm(path);
		return saved;
	}
	const [file] = await Promise.all([page.waitForEvent("download"), link.press("Enter")]);
	return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
}

test("Wan 2.7 Image Pro Images: one image quotes 10.5 credits, four need unknown-price consent, 3 of 4 save, reopen offline and download each original", async ({
	page,
	browserName,
}) => {
	test.setTimeout(75_000);
	const row = wanRows.find(({ label }) => label === "wan-2.7-image-pro");
	if (!row) throw new Error("Missing the Wan 2.7 Image Pro text row.");
	const directory = await createOwnerDirectory();
	const cacheHome = await bundledPricingHome();
	const images = await wanImages();
	const posts: unknown[] = [];
	let offline = false;
	const provider = startProviderFixtures(async (request, path) => {
		if (offline) return new Response(null, { status: 503 });
		if (path === "/poyo/submit" && request.method === "POST") {
			posts.push(await request.json());
			return wanAck();
		}
		// Four requested, three delivered: the fourth is undelivered, with no documented refund.
		if (path === `/poyo/status/${wanTask}`) return wanStatus("finished");
		const position = wanPaths.indexOf(path as (typeof wanPaths)[number]);
		if (position !== -1)
			return request.headers.has("authorization") || request.headers.has("cookie")
				? new Response(null, { status: 403 })
				: wanDelivery(images[position].bytes, images[position].mime);
		return null;
	});
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	const env = { ...provider.env, XDG_CACHE_HOME: cacheHome };
	try {
		studio = await startStudio(directory, "0", false, env);
		const { origin, port } = studio.origin;
		await claimOwner(page, studio, crypto.randomUUID());
		await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
		await page.goto(`${origin}/image`);
		await page.setViewportSize({ width: 360, height: 760 });
		await page.getByLabel("Model", { exact: true }).selectOption("poyo:wan-2.7-image-pro");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(wanPrompt);
		const size = page.getByLabel("Size", { exact: true });
		await expect(size).toHaveValue("1024x1024");
		await expect(size.locator("option")).toHaveCount(6);
		await size.selectOption("576x1024");
		const count = page.getByRole("spinbutton", { name: "Images", exact: true });
		await expect(count).toHaveValue("1");
		await count.fill("7");
		await count.blur();
		await expect(count).toHaveValue("4");

		// One image keeps the fixed per-request quote and needs no consent.
		await count.fill("1");
		await count.blur();
		await page.getByRole("button", { name: "Review request" }).click();
		const price = page.locator("[data-studio-price]");
		await expect(
			price.getByText(`Estimated ${row.credits} Poyo.ai credits per request`),
		).toBeVisible();
		await expect(page.locator("[data-studio-images]")).toHaveCount(0);
		await expect(page.getByText(/Selected size: 576 × 1024\./)).toBeVisible();
		await expect(page.getByRole("checkbox", { name: /unknown cost/ })).toHaveCount(0);
		await expect(page.getByRole("button", { name: "Queue 1 request" })).toBeEnabled();

		// Four images: the catalog rate is per request while the schema says "charged by image
		// count". The unit for N is disputed, so no total.
		await count.fill("4");
		await count.blur();
		await page.getByRole("button", { name: "Review request" }).click();
		await expect(page.locator("[data-studio-images]")).toHaveText([
			"4 independent images, in delivery order. Gallery saves them as one set by position.",
			"Expected size of each image: 576 × 1024.",
			"Each image saves on its own within the Gallery limit. Each Save attempt downloads at most 320 MiB for the set: 4 × 80 MiB. Save may retry a failed download.",
			"Poyo.ai may deliver fewer than 4 images. A refund for an image it does not deliver is not documented.",
		]);
		await expect(
			price.getByText("Unknown. Billing for more than one image is not documented."),
		).toBeVisible();
		await expect(price.getByText(/Estimated .* credits per request/)).toHaveCount(0);
		await expect(price.getByText(/images ×|assumes all/)).toHaveCount(0);
		const queue = page.getByRole("button", { name: "Queue 1 request" });
		await expect(queue).toBeDisabled();
		await page
			.getByRole("checkbox", { name: "I accept the unknown cost of this request." })
			.check();
		await expect(queue).toBeEnabled();
		expect(posts).toEqual([]);
		await queue.click();
		await viewQueuedJob(page);
		const saved = page.getByRole("link", { name: "Open saved images" });
		await expect(saved).toBeVisible({ timeout: 20_000 });
		const path = await saved.getAttribute("href");
		if (!path) throw new Error("Missing Gallery link.");
		expect(posts).toEqual([row.body(4, "576x1024")]);
		expect(
			provider.requests.filter(({ path }) => path.startsWith("/result/")).map(({ path }) => path),
		).toEqual(wanPaths.slice(0, 3));
		await page.goto(`${origin}/jobs`);
		await expect(page.getByText("Requested 4 · delivered 3 · saved 3")).toBeVisible();
		await expect(page.getByText("Saved 3 of 4")).toBeVisible();
		const traffic = provider.requests.length;

		await studio.stop();
		studio = undefined;
		offline = true;
		studio = await startStudio(directory, port, false, env);
		ownerRequest(page).reset();
		await page.goto(`${origin}/gallery`);
		await expect(page.getByRole("list", { name: "Saved media" }).getByRole("listitem")).toHaveCount(
			1,
		);
		await expect(page.getByText("3 of 4", { exact: true })).toBeVisible();
		await page.getByRole("link", { name: /Image set/ }).click();
		const positions = page.getByRole("list", { name: "Images in this set" });
		await expect(positions.getByRole("listitem")).toHaveText([
			"Image 1",
			"Image 2",
			"Image 3",
			"Image 4 · The provider did not deliver this image.",
		]);
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
			360,
		);
		const media = `${origin}${path}/media`;
		for (const [index, image] of images.slice(0, 3).entries()) {
			const position = index + 1;
			const member = `${media}/${position}`;
			expect((await page.request.get(member)).status()).toBe(401);
			const response = await ownerRequest(page).get(`${member}?download=1`);
			expect(response.headers()["cache-control"]).toBe("private, no-store");
			expect(response.headers()["content-type"]).toBe(image.mime);
			expect(await response.body()).toEqual(image.bytes);
			const selection = positions.getByRole("link", { name: `Image ${position}`, exact: true });
			// Gallery opens on image 1. Navigating there again can take focus from Download.
			if (position > 1) await selection.click();
			await expect(selection).toHaveAttribute("aria-current", "page");
			await expect(page.getByRole("img", { name: `Saved image ${position}` })).toHaveJSProperty(
				"naturalWidth",
				96,
			);
			const file = await download(
				page,
				`Download image ${position}`,
				image.mime === "image/webp",
				browserName,
			);
			expect(file.name).toMatch(new RegExp(`-${position}\\.${image.extension}$`));
			expect(file.bytes).toEqual(image.bytes);
		}
		expect((await ownerRequest(page).get(`${media}/4`)).status()).toBe(404);
		expect(provider.requests).toHaveLength(traffic);
	} finally {
		await studio?.stop();
		await provider.stop();
		await rm(cacheHome, { recursive: true, force: true });
		await rm(directory, { recursive: true, force: true });
	}
});
