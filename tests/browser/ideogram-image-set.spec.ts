import { readFile, rm } from "node:fs/promises";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page } from "@playwright/test";
import {
	ideogramAck,
	ideogramFiles,
	ideogramImages,
	ideogramPaths,
	ideogramPrompt,
	ideogramStatus,
	ideogramSubmit,
	ideogramTask,
	imageDelivery,
} from "../../src/lib/server/providers/poyo/ideogram-set.fixture";
import { d4Acknowledgement } from "../../src/lib/shared/media-catalog/filtering";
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

test("Ideogram 4.6 Images: 3 of 4 save in delivery order, reopen offline and download each original", async ({
	page,
	browserName,
}) => {
	test.setTimeout(75_000);
	const directory = await createOwnerDirectory();
	const cacheHome = await bundledPricingHome();
	const images = await ideogramImages();
	const posts: unknown[] = [];
	let offline = false;
	const provider = startProviderFixtures(async (request, path) => {
		if (offline) return new Response(null, { status: 503 });
		if (path === "/poyo/submit" && request.method === "POST") {
			posts.push(await request.json());
			return ideogramAck();
		}
		// Four requested, three delivered: the fourth is undelivered and refunded.
		if (path === `/poyo/status/${ideogramTask}`) return ideogramStatus("finished", ideogramFiles);
		const position = ideogramPaths.indexOf(path as (typeof ideogramPaths)[number]);
		if (position !== -1)
			return request.headers.has("authorization") || request.headers.has("cookie")
				? new Response(null, { status: 403 })
				: imageDelivery(images[position].bytes, images[position].mime);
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
		await page.getByLabel("Model", { exact: true }).selectOption("poyo:ideogram-v4.6");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(ideogramPrompt);
		// Images starts on 1; the steppers and typing both reach the count.
		const count = page.getByRole("spinbutton", { name: "Images", exact: true });
		await expect(count).toHaveValue("1");
		await expect(page.getByRole("button", { name: "Fewer images" })).toBeDisabled();
		await page.getByRole("button", { name: "More images" }).click();
		await expect(count).toHaveValue("2");
		// Typed key by key, a fraction keeps its decimal point, so Review names the range instead
		// of Ark clamping a dropped point's "25" to 8.
		await count.fill("");
		await count.pressSequentially("2.5");
		await count.blur();
		await expect(count).toHaveValue("2.5");
		await expect(count).toHaveAttribute("aria-invalid", "true");
		await expect(page.getByText("Use a whole number from 1 to 8 for images.")).toBeVisible();
		await expect(page.getByRole("button", { name: "Review request" })).toBeDisabled();
		await expect(page.locator("[data-studio-images]")).toHaveCount(0);
		// A comma decimal is the same fraction, not "25" clamped to 8.
		await count.fill("");
		await count.pressSequentially("2,5");
		await count.blur();
		await expect(count).toHaveValue("2.5");
		await expect(count).toHaveAttribute("aria-invalid", "true");
		await expect(page.getByText("Use a whole number from 1 to 8 for images.")).toBeVisible();
		await expect(page.getByRole("button", { name: "Review request" })).toBeDisabled();
		await count.fill("12");
		await count.blur();
		await expect(count).toHaveValue("8");
		// Focus the clamped field before selecting its text, as a keyboard user would.
		await count.click();
		await count.press("ControlOrMeta+a");
		await count.press("4");
		await expect(count).toHaveAttribute("aria-valuenow", "4");
		await count.blur();
		await expect(count).toHaveValue("4");
		await page.getByRole("button", { name: "Review request" }).click();
		const review = page.locator("[data-studio-images]");
		await expect(review).toHaveText([
			"4 independent images, in delivery order. Gallery saves them as one set by position.",
			"Expected size of each image: about 2K, which the model picks at auto.",
			"Each image saves on its own within the Gallery limit. Each Save attempt downloads at most 320 MiB for the set: 4 × 80 MiB. Save may retry a failed download.",
			"Poyo.ai may deliver fewer than 4 images, and refunds each image it does not deliver.",
		]);
		await expect(page.getByText("4 images × 12 Poyo.ai credits")).toBeVisible();
		await expect(page.getByText("At most 48 Poyo.ai credits per request")).toBeVisible();
		await expect(page.getByText("The estimate assumes all 4 images are delivered.")).toBeVisible();
		const queue = page.getByRole("button", { name: "Queue 1 request" });
		await expect(queue).toBeDisabled();
		await page.getByLabel(d4Acknowledgement("both"), { exact: true }).check();
		await queue.click();
		await viewQueuedJob(page);
		const saved = page.getByRole("link", { name: "Open saved images" });
		await expect(saved).toBeVisible({ timeout: 20_000 });
		const path = await saved.getAttribute("href");
		if (!path) throw new Error("Missing Gallery link.");
		expect(posts).toEqual([ideogramSubmit(4)]);
		expect(
			provider.requests.filter(({ path }) => path.startsWith("/result/")).map(({ path }) => path),
		).toEqual([...ideogramPaths]);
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
		await expect(page.getByRole("heading", { level: 2 })).toHaveText(["Image 1"]);
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
			360,
		);
		const media = `${origin}${path}/media`;
		for (const [index, image] of images.entries()) {
			const position = index + 1;
			const member = `${media}/${position}`;
			expect((await page.request.get(member)).status()).toBe(401);
			const response = await ownerRequest(page).get(`${member}?download=1`);
			expect(response.headers()["cache-control"]).toBe("private, no-store");
			expect(response.headers()["content-type"]).toBe(image.mime);
			expect(await response.body()).toEqual(image.bytes);
			const selection = positions.getByRole("link", { name: `Image ${position}`, exact: true });
			// The detail opens on image 1. Navigating to it again can move keyboard focus
			// while the download link is being activated.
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
