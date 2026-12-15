import { expect, type Page } from "@playwright/test";
import { markedFile } from "../fixtures/local-image";
import { signedReference } from "../fixtures/reference-edit";
import { prompt, withEditStudio } from "./edit-studio-fixture";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

// The derived edit composer and its Review on the built app: edit-only and one-reference rows,
// switching operations, a refusal and the edit price on a file Review, and a Review-only row.

async function chooseUrl(page: Page, slot: number, url: string) {
	await page
		.getByText("Use a URL", { exact: true })
		.nth(slot - 1)
		.press("Enter");
	const field = page.getByRole("textbox", {
		name: `HTTP or HTTPS URL for reference image ${slot}`,
	});
	await field.fill(url);
	await field.press("Enter");
}
const references = (page: Page) =>
	page.getByRole("group", { name: "Reference images", exact: true });
/** The composer's reference slots, filled or empty. */
const slots = (page: Page) =>
	references(page).getByRole("button", { name: /^Reference image \d+$/ });

test("ToAPIs Kling Review shows its reference limits and the eighth reference lowers the prompt cap", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const model = "kling-image-4.0";
	await withEditStudio(
		page,
		"toapis",
		"completed",
		async ({ origin, fixtures }) => {
			await page.goto(`${origin}/image`);
			await page.getByLabel("Model", { exact: true }).selectOption(`toapis:${model}`);
			await page.getByLabel("Operation", { exact: true }).selectOption("reference-image-edit");
			const promptField = page.getByRole("textbox", { name: "Prompt", exact: true });
			await promptField.fill("𝄞".repeat(4201));
			for (let slot = 1; slot <= 7; slot++)
				await chooseUrl(page, slot, signedReference.replace("?", `?slot=${slot}&`));
			const review = page.getByRole("region", { name: "Review request", exact: true });
			await expect(review.locator("[data-studio-reference-order]")).toContainText("@image_1");
			await expect(review.locator("[data-studio-reference-file-limit]")).toContainText([
				"at least 300 pixels per side",
				"Check linked images",
			]);
			await expect(promptField).toHaveAccessibleDescription("1–21,000 characters");
			const file = page.getByLabel("Reference image 8", { exact: true });
			await file.setInputFiles(await markedFile("png"));
			await expect(promptField).toHaveAccessibleDescription(
				"Use 1–4,200 characters for this model.",
			);
			await promptField.fill("𝄞".repeat(4200));
			await expect(promptField).toHaveAccessibleDescription("1–4,200 characters");
			await expect(
				review.getByText("Reference 8 has a side under 300 pixels. Choose another image."),
			).toBeVisible();
			await expect(review.getByRole("button", { name: "Queue 1 request" })).toBeDisabled();
			expect(fixtures.uploads).toEqual([]);
			expect(fixtures.submissions).toEqual([]);
		},
		undefined,
		[model, "doubao-seedream-5-5"],
	);
});

test("an edit-only row queues its edit, and a one-reference row keeps one slot that its removal refills", async ({
	page,
}) => {
	test.setTimeout(90_000);
	page.setDefaultTimeout(15_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin, fixtures }) => {
		const calls = fixtures.requests.length;
		await page.goto(`${origin}/image`);
		const model = page.getByLabel("Model", { exact: true });
		// nano-banana-2-edit has only its edit: no operation choice, and its undocumented limit.
		await model.selectOption("poyo:nano-banana-2-edit");
		await expect(page.getByLabel("Operation", { exact: true })).toHaveCount(0);
		await expect(page.getByText("Edit with references", { exact: true })).toBeVisible();
		await expect(references(page)).toContainText(
			"Poyo.ai does not document how many references this model accepts. Siluet sends 1–10.",
		);
		await expect(references(page)).toContainText(
			"Siluet sends the references in this order. Poyo.ai does not say whether order matters for this model.",
		);
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		await chooseUrl(page, 1, signedReference);
		// Each filled slot adds one empty slot until the row's maximum.
		await expect(slots(page)).toHaveCount(2);
		const review = page.getByRole("region", { name: "Review request", exact: true });
		await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
		await expect(review.getByText("Reference-guided image edit")).toBeVisible();
		await expect(review.getByRole("button", { name: "Queue 1 request" })).toBeVisible();

		// flux-dev's edit takes exactly one reference: filling it adds no slot.
		await model.selectOption("poyo:flux-dev");
		await expect(page.getByLabel("Size", { exact: true })).toHaveCount(0);
		const operation = page.getByLabel("Operation", { exact: true });
		await expect(operation).toHaveValue("reference-image-edit");
		await expect(references(page)).toContainText("This model takes exactly 1 reference.");
		await expect(references(page)).toContainText("Queue supports 1 reference:");
		await chooseUrl(page, 1, signedReference);
		await expect(slots(page)).toHaveCount(1);
		await expect(page.getByRole("button", { name: /^Remove reference image/ })).toHaveCount(1);
		// Removing the only reference leaves one empty slot, and focus moves to it.
		await page.getByRole("button", { name: /^Remove reference image/ }).press("Enter");
		await expect(slots(page)).toHaveCount(1);
		await expect(page.getByLabel("Reference image 1", { exact: true })).toBeFocused();
		await expect(page.getByRole("button", { name: /^Remove reference image/ })).toHaveCount(0);

		// Switching operations keeps the prompt and starts the references afresh.
		await chooseUrl(page, 1, signedReference);
		await operation.selectOption("text-to-image");
		await expect(references(page)).toHaveCount(0);
		await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(prompt);
		await expect(review.getByText("Text to image", { exact: true })).toBeVisible();
		await operation.selectOption("reference-image-edit");
		await expect(references(page)).toBeVisible();
		await expect(slots(page)).toHaveCount(1);
		await expect(page.getByRole("button", { name: /^Remove reference image/ })).toHaveCount(0);
		await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(prompt);
		// Composing, Review and switching made no provider call.
		expect(fixtures.requests).toHaveLength(calls);
	});
});

test("a file Review names the upload's unknown cost without an edit estimate, and the model's refusal", async ({
	page,
}) => {
	test.setTimeout(120_000);
	page.setDefaultTimeout(15_000);
	await withEditStudio(page, "poyo", "refused", async ({ origin, fixtures }) => {
		await page.goto(`${origin}/image`);
		const model = page.getByLabel("Model", { exact: true });
		const review = page.getByRole("region", { name: "Review request", exact: true });
		const promptBox = page.getByRole("textbox", { name: "Prompt", exact: true });
		// A URL edit Poyo.ai refuses for this key: one job, and the key stays.
		await model.selectOption("poyo:nano-banana-2-edit");
		await promptBox.fill(prompt);
		await chooseUrl(page, 1, signedReference);
		await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
		await review.getByRole("checkbox", { name: /unknown/ }).check();
		await review.getByRole("button", { name: "Queue 1 request" }).press("Enter");
		await viewQueuedJob(page);
		await expect(
			page.getByText("Poyo.ai refused this model for this key. The saved key is unchanged."),
		).toBeVisible({ timeout: 30_000 });
		expect(fixtures.submissions).toHaveLength(1);

		// A file Review for the same model shows the dated refusal and the unknown model price.
		await page.goto(`${origin}/image`);
		await model.selectOption("poyo:nano-banana-2-edit");
		await promptBox.fill(prompt);
		const file = page.getByLabel("Reference image 1", { exact: true });
		await file.setInputFiles(await markedFile("png"));
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./);
		await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
		await expect(review.getByRole("list", { name: "Provider disclosure" })).toContainText(
			"then submits one potentially billable edit",
		);
		await expect(review.locator("[data-studio-refusal]")).toHaveText(
			`Poyo.ai refused this model for this key on ${new Date().toISOString().slice(0, 10)}.`,
		);
		const price = review.locator("[data-studio-price]");
		await expect(price).toContainText("Unknown.");
		await expect(price).not.toContainText("Upload cost unknown.");
		// Review uploaded nothing and sent nothing more.
		expect(fixtures.uploads).toHaveLength(0);
		expect(fixtures.submissions).toHaveLength(1);
	});
});

test("bria-rmbg-3.0 is selectable for background removal, and a lost Queue's Retry keeps its own 413 advice", async ({
	page,
}) => {
	test.setTimeout(120_000);
	page.setDefaultTimeout(15_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin, fixtures }) => {
		await page.goto(`${origin}/image`);
		const model = page.getByLabel("Model", { exact: true });
		const review = page.getByRole("region", { name: "Review request", exact: true });
		// G6 queues it after the acknowledgement: its one operation, one reference slot and an
		// optional prompt.
		await model.selectOption("poyo:bria-rmbg-3.0");
		await expect(page.getByText("Remove background", { exact: true })).toBeVisible();
		await expect(page.getByText(/Queue supports\s+1\s+reference/)).toBeVisible();
		await expect(page.getByLabel("Reference image 1", { exact: true })).toBeVisible();
		await expect(review.getByRole("button", { name: "Queue 1 request" })).toBeVisible();

		// A derived file edit whose Queue answer is lost keeps its body for Retry.
		await model.selectOption("poyo:wan-2.7-image");
		await page.getByLabel("Operation", { exact: true }).selectOption("reference-image-edit");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		const file = page.getByLabel("Reference image 1", { exact: true });
		const stage = Promise.withResolvers<void>();
		await page.route("**/image/files/*", async (route) => {
			if (route.request().method() === "POST") await stage.promise;
			await route.fallback();
		});
		try {
			await file.setInputFiles(await markedFile("png"));
			await expect(file).toHaveAccessibleDescription(/Sending to Siluet/);
			await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
			await review.getByRole("button", { name: "Review when ready" }).click();
		} finally {
			stage.resolve();
		}
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./);
		await expect(page.getByLabel("Size", { exact: true })).toHaveValue("1024x768");
		await expect(review).toContainText("Selected size: 1024 × 768.");
		await review
			.getByRole("checkbox", { name: "I accept the unknown cost of this request." })
			.check();
		await page.route("**/image/file-queue", (route) => route.abort(), { times: 1 });
		await review.getByRole("button", { name: "Queue 1 request" }).press("Enter");
		const retry = review.getByRole("button", { name: "Retry", exact: true });
		await expect(retry).toBeVisible();
		// The creator moves to Seedream 5.5, which could choose ToAPIs; the lost edit cannot.
		await model.selectOption("seedream-5.5");
		await page.route(
			"**/image/file-queue",
			(route) =>
				route.fulfill({
					status: 413,
					json: {
						error: "limit",
						provider: "poyo",
						limit: 10_000_000,
						size: 12_000_000,
						position: 1,
					},
				}),
			{ times: 1 },
		);
		await retry.press("Enter");
		await expect(
			review.getByText(
				"Poyo.ai accepts files up to 10.0 MB; the cleaned copy in reference 1 is 12.0 MB. Export a smaller image.",
			),
		).toBeVisible();
		await expect(review.getByText(/Choose ToAPIs/)).toHaveCount(0);
		expect(fixtures.uploads).toHaveLength(0);
		expect(fixtures.submissions).toHaveLength(0);
	});
});
