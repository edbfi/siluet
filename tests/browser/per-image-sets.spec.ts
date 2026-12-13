import { readFile, rm } from "node:fs/promises";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page } from "@playwright/test";
import {
	perImageAck,
	perImageFiles,
	perImageImages,
	perImagePaths,
	perImagePrompt,
	perImageRows,
	perImageSource,
	perImageStatus,
	perImageTask,
} from "../../src/lib/server/providers/poyo/per-image-sets.fixture";
import { bundledPricingHome } from "../fixtures/derived-pricing";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

const extensions: Readonly<Record<string, string>> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/webp": "webp",
};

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

// S2's representative: Grok Imagine 2.0's edit, whose reference is charged once beside N images.
const grokEdit = perImageRows.find(({ label }) => label === "grok-imagine-image-2.0 edit");

test("Grok Imagine 2.0 edit Images: the reference is charged once, 3 of 4 save in delivery order, reopen offline and download each original", async ({
	page,
	browserName,
}) => {
	test.setTimeout(75_000);
	if (!grokEdit) throw new Error("Missing the Grok Imagine 2.0 edit fixture.");
	const directory = await createOwnerDirectory();
	const cacheHome = await bundledPricingHome();
	const images = await perImageImages(grokEdit.mimes);
	const posts: unknown[] = [];
	let offline = false;
	const provider = startProviderFixtures(async (request, path) => {
		if (offline) return new Response(null, { status: 503 });
		if (path === "/poyo/submit" && request.method === "POST") {
			posts.push(await request.json());
			return perImageAck();
		}
		// Four requested, three delivered: the fourth is undelivered, and no refund is documented.
		if (path === `/poyo/status/${perImageTask}`)
			return perImageStatus("finished", perImageFiles.slice(0, 3));
		const position = perImagePaths.indexOf(path as (typeof perImagePaths)[number]);
		if (position !== -1)
			return request.headers.has("authorization") || request.headers.has("cookie")
				? new Response(null, { status: 403 })
				: new Response(new Uint8Array(images[position].bytes), {
						headers: {
							"content-type": images[position].mime,
							"content-length": String(images[position].bytes.length),
						},
					});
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
		await page.getByLabel("Model", { exact: true }).selectOption("poyo:grok-imagine-image-2.0");
		await page.getByLabel("Operation", { exact: true }).selectOption("reference-image-edit");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(perImagePrompt);
		await page.getByText("Use a URL", { exact: true }).first().press("Enter");
		const url = page.getByRole("textbox", { name: "HTTP or HTTPS URL for reference image 1" });
		await url.fill(perImageSource);
		await url.press("Enter");
		// Images starts on 1 and offers the documented 1–4.
		const count = page.getByRole("spinbutton", { name: "Images", exact: true });
		await expect(count).toHaveValue("1");
		await count.fill("5");
		await count.blur();
		await expect(count).toHaveValue("4");
		await expect(
			page.getByText("1–4. Two or more save together as one Gallery set."),
		).toBeVisible();
		await page.getByRole("button", { name: "Review request" }).click();
		await expect(page.locator("[data-studio-images]")).toHaveText([
			"4 independent images, in delivery order. Gallery saves them as one set by position.",
			"Expected size of each image: 1:1 at the 2K tier. Poyo.ai does not document its pixels.",
			"Each image saves on its own within the Gallery limit. Each Save attempt downloads at most 320 MiB for the set: 4 × 80 MiB. Save may retry a failed download.",
			"Poyo.ai may deliver fewer than 4 images. A refund for an image it does not deliver is not documented.",
		]);
		// n × cell + refs × perReference: 4 × 16 + 1 × 2, and the line sums to the total.
		await expect(page.locator("[data-studio-images-price]")).toHaveText(
			"4 images × 16 Poyo.ai credits + 1 reference × 2 Poyo.ai credits",
		);
		await expect(page.getByText("Estimated 66 Poyo.ai credits per request")).toBeVisible();
		await expect(page.getByText(/At most/)).toHaveCount(0);
		await expect(page.getByText("The estimate assumes all 4 images are delivered.")).toBeVisible();
		await page.getByRole("button", { name: "Queue 1 request" }).click();
		await viewQueuedJob(page);
		const saved = page.getByRole("link", { name: "Open saved images" });
		await expect(saved).toBeVisible({ timeout: 20_000 });
		const path = await saved.getAttribute("href");
		if (!path) throw new Error("Missing Gallery link.");
		expect(posts).toEqual([grokEdit.body(4)]);
		expect(
			provider.requests.filter(({ path }) => path.startsWith("/result/")).map(({ path }) => path),
		).toEqual(perImagePaths.slice(0, 3));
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
			// The detail already opens on image 1. A second navigation can take focus from Download.
			if (position > 1) await selection.click();
			await expect(selection).toHaveAttribute("aria-current", "page");
			await expect(page.getByRole("img", { name: `Saved image ${position}` })).toHaveJSProperty(
				"naturalWidth",
				80,
			);
			const file = await download(
				page,
				`Download image ${position}`,
				image.mime === "image/webp",
				browserName,
			);
			expect(file.name).toMatch(new RegExp(`-${position}\\.${extensions[image.mime]}$`));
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
