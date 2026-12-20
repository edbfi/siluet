import { readFile } from "node:fs/promises";
import { expect, type Locator } from "@playwright/test";
import { d4Acknowledgement } from "../../src/lib/shared/media-catalog/filtering";
import { writeBundledPricing } from "../fixtures/derived-pricing";
import { markedFile } from "../fixtures/local-image";
import { providerFixtureKeys } from "../fixtures/provider-connections";
import { editedPng, signedReference } from "../fixtures/reference-edit";
import { chooseUrl, jpeg, withEditStudio } from "./edit-studio-fixture";
import { connectProvider } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

const galleryWarning =
	"Gallery saves images up to 20 megapixels. A completed billable image over that stays with the provider.";
const linkLimits =
	"For public links, use JPEG, PNG or WebP up to 20 MB each. Siluet does not check linked images.";
const fluxGuidance = [
	"Every image needs at least 256 pixels per side.",
	"The first image is the base. Refer to the images as image 1, image 2 and so on. Poyo.ai does not say whether the order of the other images matters.",
];
const museGuidance = [
	"Use @Image1 through @Image10 in the order shown. The tags are case-sensitive. Check them after moving or removing images. Siluet leaves your prompt unchanged.",
];

async function checkGuidance(panel: Locator, lines: string[]) {
	for (const text of [
		linkLimits,
		"Prepared local JPEG or PNG files can be up to 10 MB each.",
		...lines,
	])
		await expect(panel.getByText(text)).toBeVisible();
}

test("FLUX Quality and Fast keep their own 4K prices and match only the oriented base image", async ({
	page,
}) => {
	test.setTimeout(60_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin, cacheHome, fixtures }) => {
		await writeBundledPricing(cacheHome);
		const calls = fixtures.requests.length;
		await page.goto(`${origin}/image`);
		const review = page.getByRole("region", { name: "Review request" });
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		const size = page.getByLabel("Size", { exact: true });
		const operation = page.getByLabel("Operation", { exact: true });
		for (const [model, credits] of [
			["flux-3.1-image", "44.8"],
			["flux-3.1-image-fast", "17.6"],
		]) {
			await page.getByLabel("Model", { exact: true }).selectOption(`poyo:${model}`);
			await operation.selectOption("text-to-image");
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("A bronze fern");
			await expect(size).toHaveValue("auto");
			await expect(page.getByLabel("Resolution", { exact: true })).toHaveValue("4K");
			await expect(page.getByLabel("Output format", { exact: true })).toHaveValue("jpeg");
			const estimate = `Estimated ${credits} Poyo.ai credits per request`;
			await review.getByRole("button", { name: "Review request" }).click();
			await expect(queue).toBeEnabled();
			await expect(review).toContainText(estimate);
			await expect(review).toContainText(
				"The model contract declares input.enable_safety_checker: false.",
			);

			await operation.selectOption("reference-image-edit");
			await checkGuidance(page.getByRole("group", { name: "Reference images" }), fluxGuidance);
			await chooseUrl(page, 1, signedReference);
			await review.getByRole("button", { name: "Review request" }).click();
			await expect(queue).toBeEnabled();
			await checkGuidance(review, fluxGuidance);
			await expect(review).toContainText(estimate);
		}

		// A later image has to fit the same limits, even while the base is a link.
		const second = page.getByLabel("Reference image 2", { exact: true });
		await second.setInputFiles(await markedFile("png"));
		await expect(review).toContainText("Reference 2 has a side under 256 pixels.");
		await expect(queue).toBeDisabled();
		await second.setInputFiles(await jpeg(256, 384, true));
		await expect(second).toHaveAccessibleDescription(/Cleaned copy ready/);
		await expect(size).toHaveValue("auto");
		await expect(page.getByText(/Siluet does not open links, so it cannot match/)).toBeVisible();
		await page.getByRole("button", { name: "Move up reference image 2" }).press("Enter");
		await expect(size).toHaveValue("2:3");
		await review.getByRole("button", { name: "Review request" }).click();
		await expect(queue).toBeEnabled();
		await expect(review).toContainText("Estimated 17.6 Poyo.ai credits per request");
		await expect(review.getByText(galleryWarning)).toBeVisible();
		expect(fixtures.requests).toHaveLength(calls);
	});
});

test("Poyo.ai Muse Image 2 requires fresh consent after switching providers and reordering references", async ({
	page,
}) => {
	test.setTimeout(90_000);
	await withEditStudio(
		page,
		"poyo",
		"completed",
		async ({ origin, cacheHome, fixtures, restart, assertPrivate }) => {
			await writeBundledPricing(cacheHome);
			await connectProvider(page, origin, "toapis", providerFixtureKeys.toapis);
			const calls = fixtures.requests.length;
			await page.goto(`${origin}/image`);
			const picker = page.getByLabel("Model", { exact: true });
			const review = page.getByRole("region", { name: "Review request" });
			const queue = review.getByRole("button", { name: "Queue 1 request" });
			const acknowledgement = review.getByLabel(d4Acknowledgement("both"), { exact: true });
			const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
			async function acknowledge() {
				await review.getByRole("button", { name: "Review request" }).click();
				await expect(acknowledgement).toBeVisible();
				await expect(acknowledgement).not.toBeChecked();
				await expect(queue).toBeDisabled();
				await expect(review).toContainText("Estimated 1.8 Poyo.ai credits per request");
				await acknowledgement.check();
				await expect(queue).toBeEnabled();
			}
			await picker.selectOption("poyo:muse-image-2");
			await prompt.fill("A fern under glass");
			await acknowledge();
			await picker.selectOption("toapis:muse-image-2");
			await expect(queue).toBeDisabled();
			await expect(acknowledgement).toHaveCount(0);
			const operation = page.getByLabel("Operation", { exact: true });
			await operation.selectOption("reference-image-edit");
			await chooseUrl(page, 1, signedReference);
			await review.getByRole("button", { name: "Review request" }).click();
			const unknown = review.getByLabel("I accept the unknown cost of this request.");
			await expect(unknown).not.toBeChecked();
			await expect(queue).toBeDisabled();
			await unknown.check();
			await expect(queue).toBeEnabled();

			await picker.selectOption("poyo:muse-image-2");
			await expect(queue).toBeDisabled();
			await expect(unknown).toHaveCount(0);
			await expect(operation).toHaveValue("reference-image-edit");
			await expect(page.getByLabel("Reference image 2", { exact: true })).toHaveCount(0);
			await checkGuidance(page.getByRole("group", { name: "Reference images" }), museGuidance);
			const text = 'Place @Image2  under @Image1.\nKeep the label "@image1".';
			await prompt.fill(text);
			await chooseUrl(page, 1, signedReference);
			const second = page.getByLabel("Reference image 2", { exact: true });
			await second.setInputFiles(await markedFile("png"));
			await expect(second).toHaveAccessibleDescription(/Cleaned copy ready/);
			await acknowledge();
			await page.getByRole("button", { name: "Move up reference image 2" }).press("Enter");
			await expect(queue).toBeDisabled();
			await expect(prompt).toHaveValue(text);
			await expect(page.getByLabel("Size", { exact: true })).toHaveValue("4:3");
			await acknowledge();
			await checkGuidance(review, museGuidance);
			await expect(review.getByText(galleryWarning)).toBeVisible();
			expect(fixtures.requests).toHaveLength(calls);
			await queue.click();
			await viewQueuedJob(page);
			const open = page.getByRole("link", { name: "Open saved image" });
			await expect(open).toBeVisible({ timeout: 30_000 });
			expect(fixtures.uploads).toHaveLength(1);
			expect(fixtures.submissions).toEqual([
				{
					model: "muse-image-2",
					input: {
						prompt: text,
						size: "4:3",
						resolution: "2K",
						output_format: "png",
						image_urls: [fixtures.hostedFor(1), signedReference],
					},
				},
			]);
			expect(fixtures.mediaStatuses).toEqual([200]);
			await assertPrivate();
			const gallery = await open.getAttribute("href");
			await fixtures.stop();
			await restart();
			await page.goto(origin + gallery);
			await expect(page.getByText("PNG · ")).toBeVisible();
			await expect(page.getByRole("img", { name: /Saved image from job/ })).toHaveAttribute(
				"src",
				/^blob:/,
			);
			const downloading = page.waitForEvent("download");
			await page.getByRole("link", { name: "Download image", exact: true }).click();
			expect(await readFile(await (await downloading).path())).toEqual(editedPng);
			await assertPrivate();
		},
		undefined,
		["muse-image-2"],
		{ privateMarkers: [providerFixtureKeys.toapis] },
	);
});
