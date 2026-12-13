import { readFile, rm } from "node:fs/promises";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page } from "@playwright/test";
import {
	seedreamAck,
	seedreamDelivery,
	seedreamFiles,
	seedreamImages,
	seedreamPaths,
	seedreamPrompt,
	seedreamRows,
	seedreamSources,
	seedreamStatus,
	seedreamTask,
} from "../../src/lib/server/providers/poyo/seedream-sets.fixture";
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

// S5's representative: Seedream 4's edit, whose references and images share a total of 15.
test("Seedream 4 edit Images: refuse references plus images above 15, one image quotes 5 credits, four need unknown-price consent, 3 of 4 save, reopen offline and download each original", async ({
	page,
	browserName,
}) => {
	test.setTimeout(75_000);
	const row = seedreamRows.find(({ label }) => label === "seedream-4-edit");
	if (!row) throw new Error("Missing the Seedream 4 edit row.");
	const directory = await createOwnerDirectory();
	const cacheHome = await bundledPricingHome();
	const images = await seedreamImages();
	const posts: unknown[] = [];
	let offline = false;
	const provider = startProviderFixtures(async (request, path) => {
		if (offline) return new Response(null, { status: 503 });
		if (path === "/poyo/submit" && request.method === "POST") {
			posts.push(await request.json());
			return seedreamAck();
		}
		// Four requested, three delivered: the fourth is undelivered, with a partial refund.
		if (path === `/poyo/status/${seedreamTask}`)
			return seedreamStatus("finished", seedreamFiles.slice(0, 3));
		const position = seedreamPaths.indexOf(path);
		if (position !== -1)
			return request.headers.has("authorization") || request.headers.has("cookie")
				? new Response(null, { status: 403 })
				: seedreamDelivery(images[position].bytes, images[position].mime);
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
		await page.getByLabel("Model", { exact: true }).selectOption("poyo:seedream-4-edit");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(seedreamPrompt);
		await page.getByText("Use a URL", { exact: true }).first().press("Enter");
		const url = page.getByRole("textbox", { name: "HTTP or HTTPS URL for reference image 1" });
		await url.fill(seedreamSources[0]);
		await url.press("Enter");
		const count = page.getByRole("spinbutton", { name: "Images", exact: true });
		await expect(count).toHaveValue("1");
		await expect(
			page.getByText(
				"1–15, and at most 15 references and images together. Two or more save together as one Gallery set.",
			),
		).toBeVisible();
		// `seedream-4.md:26`: with one reference, 15 images exceed the total of 15, so Review waits.
		await count.fill("20");
		await count.blur();
		await expect(count).toHaveValue("15");
		await expect(
			page.getByText(
				"Use at most 14 images with 1 reference image. This model takes at most 15 references and images together.",
			),
		).toBeVisible();
		await expect(page.getByRole("button", { name: "Review request" })).toBeDisabled();
		// Review's preview names no set the count cannot send; 14 images fit and name theirs.
		const setPreview = page.locator("[data-studio-images]");
		await expect(setPreview).toHaveCount(0);
		await count.fill("14");
		await count.blur();
		await expect(setPreview.first()).toHaveText(
			"14 independent images, in delivery order. Gallery saves them as one set by position.",
		);
		expect(posts).toEqual([]);

		// One image keeps the fixed per-request quote and needs no consent.
		await count.fill("1");
		await count.blur();
		await page.getByRole("button", { name: "Review request" }).click();
		const price = page.locator("[data-studio-price]");
		await expect(price.getByText("Estimated 5 Poyo.ai credits per request")).toBeVisible();
		await expect(page.locator("[data-studio-images]")).toHaveCount(0);
		await expect(page.getByRole("checkbox", { name: /unknown cost/ })).toHaveCount(0);
		await expect(page.getByRole("button", { name: "Queue 1 request" })).toBeEnabled();

		// Four images: the billing for N is disputed, so no total.
		await count.fill("4");
		await count.blur();
		await page.getByRole("button", { name: "Review request" }).click();
		await expect(page.locator("[data-studio-images]")).toHaveText([
			"4 independent images, in delivery order. Gallery saves them as one set by position.",
			"Expected size of each image: 1:1 at the 4K tier. Poyo.ai does not document its pixels.",
			"Each image saves on its own within the Gallery limit. Each Save attempt downloads at most 320 MiB for the set: 4 × 80 MiB. Save may retry a failed download.",
			"Poyo.ai may deliver fewer than 4 images. It documents a partial refund when it generates fewer, but not the amount.",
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
		expect(posts).toEqual([row.body(4)]);
		expect(
			provider.requests.filter(({ path }) => path.startsWith("/result/")).map(({ path }) => path),
		).toEqual(seedreamPaths.slice(0, 3));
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
			// Image 1 opens by default. Navigating to it again can reset focus during Download.
			if (index) await positions.getByRole("link", { name: `Image ${position}` }).click();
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
