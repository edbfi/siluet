import { readFile, rm } from "node:fs/promises";
import { expect } from "@playwright/test";
import {
	toapisSetAck,
	toapisSetDelivery,
	toapisSetImages,
	toapisSetItem,
	toapisSetPaths,
	toapisSetPrompt,
	toapisSetRows,
	toapisSetStatus,
	toapisSetTask,
} from "../../src/lib/server/providers/toapis/image-sets.fixture";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

test("ToAPIs H3 Image Images: starts on one, four need unknown-price consent, saves by request position with a failure apart, reopens offline and downloads each original", async ({
	page,
}) => {
	test.setTimeout(75_000);
	const row = toapisSetRows.find(({ label }) => label === "minimax-h3-image");
	if (!row) throw new Error("Missing the H3 Image text row.");
	const directory = await createOwnerDirectory();
	const images = await toapisSetImages("image/jpeg");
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
		// Four requested: positions 1 and 3 out of order in `result.data[]`, position 2 failed,
		// position 4 absent from both arrays.
		if (path === `/toapis/status/${toapisSetTask}`)
			return toapisSetStatus({
				type: "image",
				data: [toapisSetItem(2, 2), toapisSetItem(0, 0)],
				failed_images: [{ image_index: 1, error: "private provider diagnostic" }],
			});
		const position = toapisSetPaths.indexOf(path);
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
		await page.getByLabel("Model", { exact: true }).selectOption("toapis:minimax-h3-image");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(toapisSetPrompt);
		// Every count starts on one image (owner decision, 2026-12-09) and stays within 1–10.
		const count = page.getByRole("spinbutton", { name: "Images", exact: true });
		await expect(count).toHaveValue("1");
		await count.fill("12");
		await count.blur();
		await expect(count).toHaveValue("10");
		await count.fill("3");
		await count.blur();
		await page.getByRole("button", { name: "More images" }).click();
		await expect(count).toHaveValue("4");

		const review = page.getByRole("region", { name: "Review request" });
		await review.getByRole("button", { name: "Review request" }).click();
		await expect(page.locator("[data-studio-images]")).toHaveText([
			"4 independent images, each at its request position. Gallery saves them as one set by position.",
			"Each image uses an automatic ratio at the 4K tier.",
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
		expect(posts).toEqual([row.body(4)]);
		expect(
			provider.requests
				.filter(({ path }) => path.startsWith("/result/"))
				.map(({ path }) => path)
				.sort(),
		).toEqual([toapisSetPaths[0], toapisSetPaths[2]].sort());
		await page.goto(`${origin}/jobs`);
		await expect(page.getByText("Requested 4 · delivered 2 · saved 2")).toBeVisible();
		await expect(page.getByText("Saved 2 of 4")).toBeVisible();
		await expect(page.getByText("private provider diagnostic")).toHaveCount(0);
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
		await expect(page.getByText("2 of 4", { exact: true })).toBeVisible();
		await page.getByRole("link", { name: /Image set/ }).click();
		const positions = page.getByRole("list", { name: "Images in this set" });
		await expect(positions.getByRole("listitem")).toHaveText([
			"Image 1",
			"Image 2 · The provider reported this image failed.",
			"Image 3",
			"Image 4 · The provider did not deliver this image.",
		]);
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
			360,
		);
		const media = `${origin}${path}/media`;
		for (const position of [1, 3]) {
			const image = images[position - 1];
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
				96,
			);
			const [file] = await Promise.all([
				page.waitForEvent("download"),
				page.getByRole("link", { name: `Download image ${position}` }).press("Enter"),
			]);
			expect(file.suggestedFilename()).toMatch(new RegExp(`-${position}\\.${image.extension}$`));
			expect(await readFile(await file.path())).toEqual(image.bytes);
		}
		for (const position of [2, 4])
			expect((await ownerRequest(page).get(`${media}/${position}`)).status()).toBe(404);
		expect(provider.requests).toHaveLength(traffic);
	} finally {
		await studio?.stop();
		await provider.stop();
		await rm(directory, { recursive: true, force: true });
	}
});

test("ToAPIs Kling Image 4.0 Images starts on one, steps within 1–9 and Reviews a set with its documented refund", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const row = toapisSetRows.find(({ label }) => label === "kling-image-4.0");
	if (!row) throw new Error("Missing the Kling Image 4.0 text row.");
	const directory = await createOwnerDirectory();
	const posts: unknown[] = [];
	const provider = startProviderFixtures(async (request, path) => {
		if (path === "/toapis/models")
			return Response.json({ success: true, object: "list", data: [{ id: row.key.model }] });
		if (path === "/toapis/submit" && request.method === "POST") posts.push(await request.json());
		return null;
	});
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		studio = await startStudio(directory, "0", false, provider.env);
		const { origin } = studio.origin;
		await claimOwner(page, studio, crypto.randomUUID());
		await connectProvider(page, origin, "toapis", providerFixtureKeys.toapis);
		await page.goto(`${origin}/image`);
		await page.getByLabel("Model", { exact: true }).selectOption("toapis:kling-image-4.0");
		await page.getByLabel("Operation", { exact: true }).selectOption("text-to-image");
		// One output by default (owner decision, 2026-12-09): the count starts on one image, the
		// down button is disabled there, and the field holds the page's 1–9.
		const count = page.getByRole("spinbutton", { name: "Images", exact: true });
		await expect(count).toHaveValue("1");
		await expect(page.getByRole("button", { name: "Fewer images" })).toBeDisabled();
		await count.fill("12");
		await count.blur();
		await expect(count).toHaveValue("9");
		await count.fill("2");
		await count.blur();
		await page.getByRole("button", { name: "More images" }).click();
		await expect(count).toHaveValue("3");
		// The stepper returns focus to its input on the next animation frame.
		await expect(count).toBeFocused();
		const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
		await prompt.fill(toapisSetPrompt);
		await expect(prompt).toHaveValue(toapisSetPrompt);
		const review = page.getByRole("region", { name: "Review request" });
		await review.getByRole("button", { name: "Review request" }).click();
		await expect(page.locator("[data-studio-images]")).toContainText([
			"3 independent images, in delivery order. Gallery saves them as one set by position.",
			"Each image uses an automatic ratio at the 4K tier.",
			"ToAPIs may deliver fewer than 3 images, and refunds each image it does not deliver.",
		]);
		// ToAPIs documents per-delivered-image settlement, so Review never calls it undocumented.
		const price = page.locator("[data-studio-price]");
		await expect(
			price.getByText("Unknown. No local estimate is available for more than one image."),
		).toBeVisible();
		await expect(price).not.toContainText("not documented");
		await expect(review.getByRole("button", { name: "Queue 1 request" })).toBeDisabled();
		expect(posts).toEqual([]);
	} finally {
		await studio?.stop();
		await provider.stop();
		await rm(directory, { recursive: true, force: true });
	}
});
