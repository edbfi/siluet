import { readFile, rm } from "node:fs/promises";
import { expect } from "@playwright/test";
import {
	klingImagesAck,
	klingImagesFiles,
	klingImagesPaths,
	klingImagesPngs,
	klingImagesPrompt,
	klingImagesRows,
	klingImagesSource,
	klingImagesStatus,
	klingImagesTask,
} from "../../src/lib/server/providers/poyo/kling-images.fixture";
import { d4Acknowledgement } from "../../src/lib/shared/media-catalog/filtering";
import { bundledPricingHome } from "../fixtures/derived-pricing";
import { markedFile } from "../fixtures/local-image";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

// S3's representative: Kling Image 4.0's edit at its preselected 8K 1:1, whose one reference is
// charged once beside N images, saved on the 8K profile.
const klingEdit = klingImagesRows.find(({ label }) => label === "edit");

test("Kling Image 4.0 edit Images: 1–9 at 8K, the reference charged once, 3 of 4 save in delivery order, reopen offline and download each original", async ({
	page,
}) => {
	test.setTimeout(75_000);
	if (!klingEdit) throw new Error("Missing the Kling Image 4.0 edit fixture.");
	const directory = await createOwnerDirectory();
	const cacheHome = await bundledPricingHome();
	const pngs = await klingImagesPngs();
	const posts: unknown[] = [];
	let offline = false;
	const provider = startProviderFixtures(async (request, path) => {
		if (offline) return new Response(null, { status: 503 });
		if (path === "/poyo/submit" && request.method === "POST") {
			posts.push(await request.json());
			return klingImagesAck();
		}
		// Four requested, three delivered: the fourth is undelivered, and no refund is documented.
		if (path === `/poyo/status/${klingImagesTask}`)
			return klingImagesStatus("finished", klingImagesFiles.slice(0, 3), klingImagesTask, 129);
		const position = klingImagesPaths.indexOf(path as (typeof klingImagesPaths)[number]);
		if (position !== -1)
			return request.headers.has("authorization") || request.headers.has("cookie")
				? new Response(null, { status: 403 })
				: new Response(new Uint8Array(pngs[position]), {
						headers: {
							"content-type": "image/png",
							"content-length": String(pngs[position].length),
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
		await page.getByLabel("Model", { exact: true }).selectOption("poyo:kling-4.0-image");
		await page.getByLabel("Operation", { exact: true }).selectOption("reference-image-edit");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(klingImagesPrompt);
		await page.getByText("Use a URL", { exact: true }).first().press("Enter");
		const url = page.getByRole("textbox", { name: "HTTP or HTTPS URL for reference image 1" });
		await url.fill(klingImagesSource);
		await url.press("Enter");
		await expect(page.getByLabel("Resolution", { exact: true })).toHaveValue("8K");
		await expect(page.getByLabel("Size", { exact: true })).toHaveValue("1:1");
		// Images starts on 1 and offers the independent 1–9; 10 belongs to the series.
		const count = page.getByRole("spinbutton", { name: "Images", exact: true });
		await expect(count).toHaveValue("1");
		const more = page.getByRole("button", { name: "More images", exact: true });
		expect(
			await more.evaluate((button) => {
				const field = button.closest('[data-scope="number-input"][data-part="root"]');
				if (!field) throw new Error("Missing Images field");
				return button.getBoundingClientRect().right - field.getBoundingClientRect().right;
			}),
		).toBeLessThanOrEqual(1);
		// The acknowledgement appears only after the signed Review replaces the draft preview.
		const size = page.getByLabel("Size", { exact: true });
		await size.selectOption("auto");
		await page.getByRole("button", { name: "Review request" }).click();
		await expect(page.getByLabel(d4Acknowledgement("both"), { exact: true })).toBeVisible();
		await expect(page.locator("[data-studio-reference-file-limit]")).toHaveText([
			"Poyo.ai reference limits are up to 30 MB per image, at least 300 pixels per side, and a long-to-short side ratio up to 2.5:1.",
			"Siluet checks prepared local files. Check linked images against these limits before queuing.",
		]);
		await expect(page.locator("[data-studio-gallery]")).toContainText(
			"At 8K, Poyo.ai chooses the ratio automatically from the prompt and reference images.",
		);
		await size.selectOption("1:1");
		// A prepared second image must satisfy the same limits as the linked first image.
		await page
			.getByLabel("Reference image 2 · @Image2", { exact: true })
			.setInputFiles(await markedFile("jpeg"));
		await expect(
			page.getByText("Reference 2 has a side under 300 pixels. Choose another image."),
		).toBeVisible();
		await expect(page.getByRole("button", { name: "Queue 1 request" })).toBeDisabled();
		expect(provider.requests.filter(({ path }) => path === "/poyo/upload")).toEqual([]);
		expect(posts).toEqual([]);
		await page.getByRole("button", { name: /^Remove reference image 2/ }).click();
		await count.fill("10");
		await count.blur();
		await expect(count).toHaveValue("9");
		await expect(
			page.getByText("1–9. Two or more save together as one Gallery set."),
		).toBeVisible();
		await count.fill("4");
		await count.blur();
		await expect(count).toHaveValue("4");
		await page.getByRole("button", { name: "Review request" }).click();
		await expect(page.locator("[data-studio-images]")).toHaveText([
			"4 independent images, in delivery order. Gallery saves them as one set by position.",
			"Poyo.ai’s 8K example at 1:1 is 8192 × 8192.",
			"Each image saves on its own within the Gallery limit. Each Save attempt downloads at most 1028 MiB for the set: 4 × 257 MiB. Save may retry a failed download.",
			"Poyo.ai may deliver fewer than 4 images. A refund for an image it does not deliver is not documented.",
		]);
		// n × cell + refs × perReference: 4 × 32 + 1 × 1, never the reference four times.
		await expect(page.locator("[data-studio-images-price]")).toHaveText(
			"4 images × 32 Poyo.ai credits + 1 reference × 1 Poyo.ai credits",
		);
		await expect(page.getByText("Estimated 129 Poyo.ai credits per request")).toBeVisible();
		await expect(page.getByText(/At most/)).toHaveCount(0);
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
		expect(posts).toEqual([klingEdit.body(4)]);
		expect(
			provider.requests.filter(({ path }) => path.startsWith("/result/")).map(({ path }) => path),
		).toEqual(klingImagesPaths.slice(0, 3));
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
		for (const [index, bytes] of pngs.slice(0, 3).entries()) {
			const position = index + 1;
			const member = `${media}/${position}`;
			expect((await page.request.get(member)).status()).toBe(401);
			const response = await ownerRequest(page).get(`${member}?download=1`);
			expect(response.headers()["cache-control"]).toBe("private, no-store");
			expect(response.headers()["content-type"]).toBe("image/png");
			expect(await response.body()).toEqual(bytes);
			const selection = positions.getByRole("link", { name: `Image ${position}` });
			// The first image is already open. Selecting it again can reset focus during Enter.
			if (position === 1) await expect(selection).toHaveAttribute("aria-current", "page");
			else await selection.click();
			await expect(page.getByRole("img", { name: `Saved image ${position}` })).toHaveJSProperty(
				"naturalWidth",
				80,
			);
			const link = page.getByRole("link", { name: `Download image ${position}` });
			const [file] = await Promise.all([page.waitForEvent("download"), link.press("Enter")]);
			expect(file.suggestedFilename()).toMatch(new RegExp(`-${position}\\.png$`));
			expect(await readFile(await file.path())).toEqual(bytes);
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
