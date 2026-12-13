import { readFile, rm } from "node:fs/promises";
import { expect } from "@playwright/test";
import {
	toapisSetAck,
	toapisSetDelivery,
	toapisSetStatus,
	toapisSetTask,
} from "../../src/lib/server/providers/toapis/image-sets.fixture";
import {
	sequentialImages,
	sequentialPaths,
	sequentialPrompt,
	sequentialResult,
	sequentialSetRows,
	sequentialSource,
} from "../../src/lib/server/providers/toapis/sequential-sets.fixture";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

test("ToAPIs Seedream 4.0 sequential set: starts on two, four with a reference need unknown-price consent, a short delivery saves in order, reopens offline and downloads each original", async ({
	page,
}) => {
	test.setTimeout(75_000);
	const row = sequentialSetRows[0];
	const directory = await createOwnerDirectory();
	const images = await sequentialImages();
	const posts: unknown[] = [];
	let offline = false;
	const provider = startProviderFixtures(async (request, path) => {
		if (offline) return new Response(null, { status: 503 });
		if (path === "/toapis/models")
			return Response.json({ success: true, object: "list", data: [{ id: row.key.model }] });
		if (path === "/toapis/submit" && request.method === "POST") {
			posts.push(await request.json());
			return toapisSetAck();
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
		await page.getByLabel("Model", { exact: true }).selectOption(`toapis:${row.key.model}`);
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
		await page.getByText("Use a URL", { exact: true }).first().press("Enter");
		const link = page.getByRole("textbox", { name: "HTTP or HTTPS URL for reference image 1" });
		await link.fill(sequentialSource);
		await link.press("Enter");

		const review = page.getByRole("region", { name: "Review request" });
		await review.getByRole("button", { name: "Review request" }).click();
		// A Seedream series with a reference is still a series, as the composer calls it.
		await expect(
			page
				.getByRole("term")
				.filter({ hasText: /^Operation$/ })
				.locator("xpath=following-sibling::dd[1]"),
		).toHaveText("Image series");
		await expect(page.locator("[data-studio-images]")).toHaveText([
			"A series of 4 images, in delivery order. Gallery saves them as one set by position.",
			"Listed reference size of each image: 4096 × 4096.",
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
		await review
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
		expect(posts).toEqual([row.body(4, [sequentialSource])]);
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
