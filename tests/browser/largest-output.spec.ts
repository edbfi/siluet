// Every model starts on its largest verifiable output (G16), in the built app: Poyo.ai image and
// video rows, shipped H3 Max, and the ToAPIs composers, whose defaults were already their largest.
import { rm } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import bundled from "../../pricing/v1/poyo.json";
import { largeGalleryStatement } from "../../src/lib/shared/image-studio/derived-review";
import { d4Acknowledgement } from "../../src/lib/shared/media-catalog/filtering";
import { creditUnits, formatCredits } from "../../src/lib/shared/pricing/decimal";
import { writeBundledPricing } from "../fixtures/derived-pricing";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { writeReviewPricing } from "../fixtures/review-pricing";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

const task = "poyo_largest_output_1";
const prompt = "A lighthouse at dusk";

/**
 * A fresh studio on offline fixtures, signed in with one provider's key. Poyo.ai quotes from the
 * bundled pair reconfirmed now; ToAPIs from the review fixture's rates.
 */
async function studioWith(page: Page, provider: "poyo" | "toapis") {
	const directory = await createOwnerDirectory();
	const cacheHome = await createOwnerDirectory();
	if (provider === "poyo") await writeBundledPricing(cacheHome, { basis: true });
	// Fresh ToAPIs evidence: an aged copy would post-date a bundle observed within that age.
	else await writeReviewPricing(cacheHome, 0);
	const submitted: { model: string; input: Record<string, unknown> }[] = [];
	const fixtures = startProviderFixtures(async (request, path) => {
		if (path === "/poyo/submit") {
			submitted.push(await request.json());
			return Response.json({ code: 200, data: { task_id: task, status: "not_started" } });
		}
		if (path === `/poyo/status/${task}`)
			return Response.json({ code: 200, data: { task_id: task, status: "running" } });
		return null;
	});
	const server = await startStudio(directory, "0", false, {
		...fixtures.env,
		XDG_CACHE_HOME: cacheHome,
	});
	const { origin } = server.origin;
	await expect.poll(server.token).not.toBe("");
	await claimOwner(page, server, crypto.randomUUID());
	await connectProvider(page, origin, provider, providerFixtureKeys[provider]);
	return {
		origin,
		submitted,
		async stop() {
			await server.stop();
			await fixtures.stop();
			await rm(directory, { recursive: true, force: true });
			await rm(cacheHome, { recursive: true, force: true });
		},
	};
}

test("Kling Image 4.0 opens at 8K and 1:1, quotes 32 and sends both; gpt-image-2 announces 2K for 1:1", async ({
	page,
}) => {
	test.setTimeout(120_000);
	const studio = await studioWith(page, "poyo");
	try {
		await page.goto(`${studio.origin}/image`);
		const model = page.getByLabel("Model", { exact: true });
		await model.selectOption("poyo:kling-4.0-image");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		await expect(page.getByLabel("Resolution", { exact: true })).toHaveValue("8K");
		await expect(page.getByLabel("Size", { exact: true })).toHaveValue("1:1");
		const review = page.getByRole("region", { name: "Review request" });
		for (const [size, selection] of [
			["16:9", "You selected 16:9 at the 8K tier."],
			["auto", "At 8K, Poyo.ai chooses the ratio automatically from the prompt."],
		]) {
			await page.getByLabel("Size", { exact: true }).selectOption(size);
			await review.getByRole("button", { name: "Review request" }).click();
			await expect(review.locator("[data-studio-gallery]")).toHaveText(
				`${selection} ${largeGalleryStatement}`,
			);
			await expect(review.getByText("Estimated 32 Poyo.ai credits per request")).toBeVisible();
			await expect(review.getByRole("checkbox", { name: /unknown cost/ })).toHaveCount(0);
		}
		await page.getByLabel("Size", { exact: true }).selectOption("1:1");
		await review.getByRole("button", { name: "Review request" }).click();
		await expect(review.getByText("Estimated 32 Poyo.ai credits per request")).toBeVisible();
		await expect(review.getByText(largeGalleryStatement)).toBeVisible();
		await review.getByLabel(d4Acknowledgement("both"), { exact: true }).check();
		await review.getByRole("button", { name: "Queue 1 request" }).click();
		await viewQueuedJob(page);
		await expect.poll(() => studio.submitted.length).toBe(1);
		expect(studio.submitted[0]).toMatchObject({
			model: "kling-4.0-image",
			input: { resolution: "8K", size: "1:1" },
		});

		await page.goto(`${studio.origin}/image`);
		await model.selectOption("poyo:gpt-image-2");
		await expect(page.getByLabel("Resolution", { exact: true })).toHaveValue("4K");
		await expect(page.getByLabel("Size", { exact: true })).toHaveValue("16:9");
		await page.getByLabel("Size", { exact: true }).selectOption("1:1");
		await expect(page.getByText("Resolution changed to 2K: 1:1 uses 2K.")).toBeVisible();
		await expect(page.getByLabel("Resolution", { exact: true })).toHaveValue("2K");
	} finally {
		await studio.stop();
	}
});

test("Seedance 2 opens at 1080p and 1:1 and quotes 360, its starting frame at 720p; H3 Max quotes 1080p", async ({
	page,
}) => {
	test.setTimeout(120_000);
	const studio = await studioWith(page, "poyo");
	try {
		await page.goto(`${studio.origin}/video`);
		const picker = page.getByLabel("Video model and provider");
		await picker.selectOption("seedance-2");
		await expect(page.getByRole("heading", { name: "seedance-2 · Poyo.ai" })).toBeVisible();
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		const resolution = page.getByRole("combobox", { name: "Resolution" });
		await expect(resolution).toHaveValue("1080p");
		await expect(page.getByRole("radio", { name: "1:1", exact: true })).toBeChecked();
		const review = page.getByRole("region", { name: "Review", exact: true });
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		// 1080p for the default 4 s at the bundled per-second rate.
		const seconds = 4n;
		const quote = formatCredits(creditUnits(bundled.rates["seedance-2"].table["1080p"]) * seconds);
		expect(quote).toBe("360");
		await expect(
			review.getByText(`Estimated ${quote} Poyo.ai credits`, { exact: false }),
		).toBeVisible();
		await page.getByRole("radio", { name: "Animate a still" }).check();
		await expect(resolution).toHaveValue("720p");

		await page.goto(`${studio.origin}/video?model=h3-max`);
		await expect(page.getByRole("heading", { name: "H3 Max · Poyo.ai" })).toBeVisible();
		await expect(resolution).toHaveValue("1080p");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		// The bundle at 30fb3ca prices 1080p: the default 5 s at its per-second rate.
		const h3 = formatCredits(creditUnits(bundled.rates["h3-max"].resolutions["1080p"]) * 5n);
		expect(h3).toBe("160");
		await expect(
			review.getByText(`Estimated ${h3} Poyo.ai credits`, { exact: false }),
		).toBeVisible();
		await expect(
			page.getByRole("checkbox", { name: "I accept the estimate and Gallery Save limitations." }),
		).toBeVisible();
		expect(studio.submitted).toEqual([]);
	} finally {
		await studio.stop();
	}
});

test("ToAPIs Seedream 5.5 opens at 3K with its quote, and ToAPIs Seedance 2.5 at 720p", async ({
	page,
}) => {
	test.setTimeout(90_000);
	const studio = await studioWith(page, "toapis");
	try {
		await page.goto(`${studio.origin}/image`);
		await page.getByLabel("Model", { exact: true }).selectOption("seedream-5.5");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		await expect(page.getByLabel("Resolution", { exact: true })).toHaveValue("3K");
		await expect(page.locator("[data-studio-price]")).toContainText(
			"Estimated 12.64 ToAPIs credits per request",
		);

		await page.goto(`${studio.origin}/video`);
		await expect(page.getByRole("combobox", { name: "Resolution" })).toHaveValue("720p");
	} finally {
		await studio.stop();
	}
});
