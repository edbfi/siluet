import { readFile, rm } from "node:fs/promises";
import { expect } from "@playwright/test";
import {
	toapisSetAck,
	toapisSetDelivery,
	toapisSetRejected,
	toapisSetStatus,
	toapisSetTask,
} from "../../src/lib/server/providers/toapis/image-sets.fixture";
import {
	seedreamSet,
	sequentialImages,
	sequentialPaths,
	sequentialPrompt,
	sequentialResult,
	sequentialSource,
} from "../../src/lib/server/providers/toapis/sequential-sets.fixture";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { chooseUrl } from "./edit-studio-fixture";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

test("ToAPIs Seedream 5.0 sequential set: starts on two, web search with a reference needs fresh consent, a short delivery saves in order, reopens offline and downloads each original", async ({
	page,
}) => {
	test.setTimeout(75_000);
	const directory = await createOwnerDirectory();
	const images = await sequentialImages();
	const posts: unknown[] = [];
	let offline = false;
	const provider = startProviderFixtures(async (request, path) => {
		if (offline) return new Response(null, { status: 503 });
		if (path === "/toapis/models")
			return Response.json({
				success: true,
				object: "list",
				data: [{ id: seedreamSet.key.model }],
			});
		if (path === "/toapis/submit" && request.method === "POST") {
			posts.push(await request.json());
			return posts.length === 1 ? toapisSetRejected() : toapisSetAck();
		}
		// Four requested, three delivered: `max_images` is a maximum.
		if (path === `/toapis/status/${toapisSetTask}`) return toapisSetStatus(sequentialResult(3));
		const position = sequentialPaths.indexOf(path);
		if (position !== -1)
			return request.headers.has("authorization") || request.headers.has("cookie")
				? new Response(null, { status: 403 })
				: toapisSetDelivery(images[position].bytes, images[position].mime);
		return null;
	});
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		studio = await startStudio(directory, "0", false, provider.env);
		const { origin, port } = studio.origin;
		await claimOwner(page, studio, crypto.randomUUID());
		await connectProvider(page, origin, "toapis", providerFixtureKeys.toapis);
		await page.goto(`${origin}/image`);
		await page.setViewportSize({ width: 360, height: 760 });
		await page.getByLabel("Model", { exact: true }).selectOption(`toapis:${seedreamSet.key.model}`);
		await page.getByLabel("Operation", { exact: true }).selectOption("sequential-image-set");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(sequentialPrompt);
		// Images starts on its documented minimum, two (owner decision, 2026-12-09), within 2–15.
		const count = page.getByRole("spinbutton", { name: "Images", exact: true });
		await expect(count).toHaveValue("2");
		await count.fill("16");
		// Select the clamped count before Ark's queued input sync can run.
		const selection = await count.evaluate(async (input: HTMLInputElement) => {
			input.blur();
			await Promise.resolve();
			input.focus();
			input.select();
			await new Promise(requestAnimationFrame);
			return [input.selectionStart, input.selectionEnd];
		});
		await expect(count).toHaveValue("15");
		expect(selection).toEqual([0, 2]);
		await count.press("4");
		await count.blur();
		await expect(count).toHaveValue("4");
		await chooseUrl(page, 1, sequentialSource);

		const review = page.getByRole("region", { name: "Review request" });
		const openReview = review.getByRole("button", { name: "Review request", exact: true });
		const search = page.getByLabel("Web search (optional)", { exact: true });
		await expect(search).toHaveValue("");
		await openReview.click();
		// A Seedream series with a reference is still a series, as the composer calls it.
		await expect(
			page
				.getByRole("term")
				.filter({ hasText: /^Operation$/ })
				.locator("xpath=following-sibling::dd[1]"),
		).toHaveText("Image series");
		await expect(page.locator("[data-studio-images]")).toHaveText([
			"A series of 4 images, in delivery order. Gallery saves them as one set by position.",
			"Listed reference size of each image: 3072 × 3072.",
			"Each image saves on its own within the Gallery limit. Each Save attempt downloads at most 320 MiB for the set: 4 × 80 MiB. Save may retry a failed download.",
			"ToAPIs may deliver fewer than 4 images. A refund for an image it does not deliver is not documented.",
		]);
		await expect(
			page
				.locator("[data-studio-price]")
				.getByText("Unknown. Billing for more than one image is not documented."),
		).toBeVisible();
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		await expect(queue).toBeDisabled();
		const consent = review.getByLabel("I accept the unknown cost of this request.");
		await consent.check();
		await expect(queue).toBeEnabled();

		await search.selectOption("web_search");
		await openReview.click();
		await expect(consent).toBeVisible();
		const contract = review.locator("[data-studio-contract]");
		await expect(contract).toContainText(
			"ToAPIs shows web search only for doubao-seedream-5-0 text-to-image.",
		);
		await expect(contract).toContainText("Search for image sets is unverified.");
		await expect(review).toContainText("does not document the price");
		await expect(consent).not.toBeChecked();
		await expect(queue).toBeDisabled();
		await consent.check();
		await expect(queue).toBeEnabled();
		expect(posts).toEqual([]);
		await queue.click();
		await viewQueuedJob(page);
		// Only a refused request can offer Run again here. Reusing the settings
		// must leave the link behind and require a new approval.
		const again = page.getByRole("link", { name: "Run again", exact: true });
		await expect(again).toBeVisible();
		await again.click();
		await expect(search).toHaveValue("web_search");
		await expect(count).toHaveValue("4");
		await expect(
			page.getByText("Attach the files or links again.", { exact: false }),
		).toBeVisible();
		await review.getByRole("tab", { name: "Outgoing request" }).click();
		await expect(review.locator("pre code")).not.toContainText("image_urls");
		await review.getByRole("tab", { name: "Review", exact: true }).click();
		await chooseUrl(page, 1, sequentialSource);
		await openReview.click();
		await expect(consent).toBeVisible();
		await expect(consent).not.toBeChecked();
		await expect(queue).toBeDisabled();
		expect(posts).toHaveLength(1);
		await consent.check();
		await queue.click();
		await viewQueuedJob(page);
		const saved = page.getByRole("link", { name: "Open saved images" });
		await expect(saved).toBeVisible({ timeout: 20_000 });
		const path = await saved.getAttribute("href");
		if (!path) throw new Error("Missing Gallery link.");
		const body = seedreamSet.body(4, [sequentialSource]);
		const requested = { ...body, metadata: { ...body.metadata, tools: [{ type: "web_search" }] } };
		expect(posts).toEqual([requested, requested]);
		await page.goto(`${origin}/jobs`);
		await expect(page.getByText("Requested 4 · delivered 3 · saved 3")).toBeVisible();
		await expect(page.getByText("Saved 3 of 4")).toBeVisible();
		const traffic = provider.requests.length;

		// Restart with fixture traffic disabled, and renew the session.
		await studio.stop();
		studio = undefined;
		offline = true;
		studio = await startStudio(directory, port, false, provider.env);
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
		for (const position of [1, 2, 3]) {
			const image = images[position - 1];
			const member = `${media}/${position}`;
			expect((await page.request.get(member)).status()).toBe(401);
			const response = await ownerRequest(page).get(`${member}?download=1`);
			expect(response.headers()["cache-control"]).toBe("private, no-store");
			expect(response.headers()["content-type"]).toBe(image.mime);
			expect(await response.body()).toEqual(image.bytes);
			await positions.getByRole("link", { name: `Image ${position}` }).click();
			// Image 1 is already visible while its position link is still navigating.
			await expect(page).toHaveURL(`${origin}${path}?position=${position}`);
			await expect(page.getByRole("img", { name: `Saved image ${position}` })).toHaveJSProperty(
				"naturalWidth",
				64,
			);
			const [file] = await Promise.all([
				page.waitForEvent("download"),
				page.getByRole("link", { name: `Download image ${position}` }).press("Enter"),
			]);
			expect(file.suggestedFilename()).toMatch(new RegExp(`-${position}\\.${image.extension}$`));
			expect(await readFile(await file.path())).toEqual(image.bytes);
		}
		expect((await ownerRequest(page).get(`${media}/4`)).status()).toBe(404);
		expect(provider.requests).toHaveLength(traffic);
	} finally {
		await studio?.stop();
		await provider.stop();
		await rm(directory, { recursive: true, force: true });
	}
});
