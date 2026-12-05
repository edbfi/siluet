// The output ratio follows the input image (G15), end to end in the built app on offline fixtures:
// the matched ratio is what Review shows and sends, and ToAPIs Seedream 5.5 keeps its priced tier.
import { expect, type Page } from "@playwright/test";
import sharp from "sharp";
import { exifOrientation } from "../fixtures/local-image";
import { prompt, withEditStudio } from "./edit-studio-fixture";
import { test } from "./studio-test";

/** A JPEG of `width × height`, optionally stored sideways (EXIF orientation 6) as a phone does. */
async function jpeg(width: number, height: number, sideways = false) {
	const [w, h] = sideways ? [height, width] : [width, height];
	const bytes = await sharp({
		create: { width: w, height: h, channels: 3, background: { r: 90, g: 120, b: 150 } },
	})
		.jpeg({ quality: 85 })
		.toBuffer();
	const buffer = sideways
		? Buffer.concat([bytes.subarray(0, 2), exifOrientation(6), bytes.subarray(2)])
		: bytes;
	return { name: `photo-${width}x${height}.jpg`, mimeType: "image/jpeg", buffer };
}

async function outgoing(page: Page) {
	const review = page.getByRole("region", { name: "Review request", exact: true });
	await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
	await review.getByRole("tab", { name: "Outgoing request" }).click();
	const json = JSON.parse((await review.getByLabel("JSON request body").textContent()) ?? "");
	await review.getByRole("tab", { name: "Review", exact: true }).click();
	return json as { input: Record<string, unknown> };
}

test("a sideways phone photo on nano-banana-2-edit selects and sends 3:4; an override sticks until Match", async ({
	page,
}) => {
	test.setTimeout(150_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin }) => {
		await page.goto(`${origin}/image`);
		await page.getByLabel("Model", { exact: true }).selectOption("poyo:nano-banana-2-edit");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		const file = page.getByLabel("Reference image 1", { exact: true });
		const size = page.getByLabel("Size", { exact: true });
		await file.setInputFiles(await jpeg(3024, 4032, true));
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./, { timeout: 30_000 });
		await expect(size).toHaveValue("3:4");
		expect((await outgoing(page)).input.size).toBe("3:4");
		// The creator's 1:1 survives a new file; Match restores the closest ratio.
		await size.selectOption("1:1");
		await file.setInputFiles(await jpeg(2000, 3000));
		await expect(page.getByRole("button", { name: "Use 2:3, closest to 2000 × 3000" })).toBeVisible(
			{
				timeout: 30_000,
			},
		);
		await expect(size).toHaveValue("1:1");
		expect((await outgoing(page)).input.size).toBe("1:1");
		await file.setInputFiles(await jpeg(3024, 4032, true));
		const match = page.getByRole("button", { name: "Use 3:4, closest to 3024 × 4032" });
		await match.click();
		await expect(size).toHaveValue("3:4");
		expect((await outgoing(page)).input.size).toBe("3:4");
	});
});

test("a local 2000 × 3000 starting frame on wan2.7-image-to-video reviews 3:4 with the checked-frame statement", async ({
	page,
}) => {
	test.setTimeout(150_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin }) => {
		await page.goto(`${origin}/video`);
		await page.getByLabel("Video model and provider").selectOption("wan2.7-image-to-video");
		await page.getByRole("radio", { name: "Animate a still" }).check();
		await page.getByRole("textbox", { name: "Prompt" }).fill("A paper boat drifts");
		await page.getByLabel("Starting frame file").setInputFiles(await jpeg(2000, 3000));
		await expect(page.getByText("Cleaned copy ready.")).toBeVisible({ timeout: 30_000 });
		await expect(page.getByRole("radio", { name: "3:4", exact: true })).toBeChecked();
		const reviewed = page.waitForRequest(
			(request) => new URL(request.url()).pathname === "/video/file-review",
		);
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		const body = (await reviewed).postDataJSON() as { draft: { options: Record<string, unknown> } };
		expect(body.draft.options.aspect_ratio).toBe("3:4");
		const review = page.getByRole("region", { name: "Review", exact: true });
		await expect(
			review.getByText("Siluet checked this starting frame: 2000 × 3000.", { exact: false }),
		).toBeVisible();
	});
});

test("ToAPIs Seedream 5.5 matches a sideways phone photo and keeps its 3K price", async ({
	page,
}) => {
	test.setTimeout(150_000);
	await withEditStudio(page, "toapis", "completed", async ({ origin }) => {
		await page.goto(`${origin}/image`);
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		await page.getByLabel("Operation", { exact: true }).selectOption("edit");
		const mode = page.getByLabel("Size mode", { exact: true });
		const resolution = page.getByLabel("Resolution", { exact: true });
		const aspectRatio = page.getByRole("combobox", { name: "Aspect ratio", exact: true });
		const before = await mode.inputValue();
		await expect(aspectRatio).toHaveValue("");
		await expect(resolution).toHaveValue("3K");
		const review = page.getByRole("region", { name: "Review request", exact: true });
		const file = page.getByLabel("Reference image 1", { exact: true });
		await file.setInputFiles(await jpeg(3024, 4032, true));
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./, { timeout: 30_000 });
		await expect(mode).toHaveValue(before);
		await expect(resolution).toHaveValue("3K");
		await expect(aspectRatio).toHaveValue("3:4");
		await expect(
			page.getByText(
				"Aspect ratio 3:4, the closest this model offers to reference 1 (3024 × 4032).",
				{
					exact: true,
				},
			),
		).toBeVisible();
		await expect(
			page.getByRole("button", { name: /^Use .*(closest to|which follows)/ }),
		).toHaveCount(0);
		await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
		await expect(review.locator("[data-studio-price]")).toContainText(
			"Estimated 13.92 ToAPIs credits per request",
		);
	});
});
