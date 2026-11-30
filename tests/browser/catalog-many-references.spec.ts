import { expect, type Page } from "@playwright/test";
import { markedFile } from "../fixtures/local-image";
import { signedReference } from "../fixtures/reference-edit";
import { prompt, withEditStudio } from "./edit-studio-fixture";
import { ownerRequest } from "./owner-session";
import { test } from "./studio-test";

// More than 10 Poyo.ai references on the built app (G6b): minimax-h3-image's 16 ordered slots and
// nano-banana-pro-edit's 14, and more than 10 local files, which Review names and never queues.

const uploadLimit = (replace: number) =>
	`Poyo.ai takes at most 10 uploaded files in one request. Replace ${replace} of them with public image links.`;
const references = (page: Page) =>
	page.getByRole("group", { name: "Reference images", exact: true });
const slots = (page: Page) =>
	references(page).getByRole("button", { name: /^Reference image \d+$/ });
const url = (index: number) => signedReference.replace("?", `?slot=${index}&`);

async function chooseUrl(page: Page, slot: number, value: string) {
	await page
		.getByText("Use a URL", { exact: true })
		.nth(slot - 1)
		.press("Enter");
	const field = page.getByRole("textbox", {
		name: `HTTP or HTTPS URL for reference image ${slot}`,
	});
	await field.fill(value);
	await field.press("Enter");
}
async function editWith(page: Page, model: string) {
	await page.getByLabel("Model", { exact: true }).selectOption(model);
	const operation = page.getByLabel("Operation", { exact: true });
	if (await operation.count()) await operation.selectOption("reference-image-edit");
	await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
}
/** Every Review and Queue request the page sends, by path. */
function reviewsAndQueues(page: Page) {
	const sent: string[] = [];
	page.on("request", (request) => {
		const { pathname } = new URL(request.url());
		if (/^\/image\/(file-)?(review|queue)$/.test(pathname)) sent.push(pathname);
	});
	return sent;
}

test("minimax offers 16 ordered slots and Pro 14 with the order caveat", async ({ page }) => {
	test.setTimeout(120_000);
	page.setDefaultTimeout(15_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin, fixtures }) => {
		const calls = fixtures.requests.length;
		await page.goto(`${origin}/image`);
		await editWith(page, "minimax-h3-image");
		await expect(references(page)).toContainText("Queue supports 1–16 references in order");
		await expect(references(page)).toContainText("This model takes 1–16 references.");
		await expect(references(page)).toContainText("Poyo.ai uses the references in this order.");
		for (let slot = 1; slot <= 16; slot++) await chooseUrl(page, slot, url(slot));
		// The sixteenth reference fills the last slot: no seventeenth appears.
		await expect(slots(page)).toHaveCount(16);
		const review = page.getByRole("region", { name: "Review request", exact: true });
		await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
		await expect(review.locator("[data-studio-reference-limit]")).toHaveText(
			"This model takes 1–16 references.",
		);
		await expect(review.getByRole("button", { name: "Queue 1 request" })).toBeVisible();

		await editWith(page, "nano-banana-pro-edit");
		await expect(references(page)).toContainText("This model takes 1–14 references.");
		await expect(references(page)).toContainText(
			"Siluet sends the references in this order. Poyo.ai does not say whether order matters for this model.",
		);
		expect(fixtures.requests).toHaveLength(calls);
	});
});

test("eleven local files name the upload limit and offer no Queue, even disconnected, and the draft survives", async ({
	page,
}) => {
	test.setTimeout(180_000);
	page.setDefaultTimeout(20_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin, fixtures }) => {
		const sent = reviewsAndQueues(page);
		await page.goto(`${origin}/image`);
		await editWith(page, "minimax-h3-image");
		for (let slot = 1; slot <= 11; slot++)
			await page
				.getByLabel(`Reference image ${slot}`, { exact: true })
				.setInputFiles(await markedFile("png", slot));
		const review = page.getByRole("region", { name: "Review request", exact: true });
		// The composer and Review both name the limit, and Review offers neither Review nor Queue.
		await expect(references(page)).toContainText(uploadLimit(1));
		await expect(review.getByRole("status")).toContainText(uploadLimit(1));
		await expect(review.getByRole("button", { name: /^Queue/ })).toHaveCount(0);
		await expect(review.getByRole("button", { name: "Review request" })).toHaveCount(0);
		// Replacing one file with a public link brings Review back.
		await page.getByRole("button", { name: "Remove reference image 11" }).press("Enter");
		await chooseUrl(page, 11, url(11));
		await expect(review.getByRole("button", { name: "Review request" })).toBeVisible();
		await page
			.getByLabel("Reference image 12", { exact: true })
			.setInputFiles(await markedFile("png", 12));
		await page
			.getByLabel("Reference image 13", { exact: true })
			.setInputFiles(await markedFile("png", 13));
		await expect(review.getByRole("status")).toContainText(uploadLimit(2));

		// Disconnected, the draft round-trips through Jobs and still shows only the limit.
		const removed = await ownerRequest(page).post(`${origin}/settings/providers?/remove`, {
			headers: { origin, accept: "text/html" },
			form: { provider: "poyo" },
		});
		expect(removed.ok()).toBe(true);
		await page.getByRole("link", { name: "Jobs", exact: true }).click();
		await expect(page).toHaveURL(/\/jobs/);
		await page.getByRole("link", { name: "Image Studio", exact: true }).click();
		await expect(page.getByLabel("Model", { exact: true })).toHaveValue("minimax-h3-image");
		await expect(slots(page)).toHaveCount(14);
		await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(prompt);
		await expect(review.getByRole("status")).toContainText(uploadLimit(2));
		await expect(review.getByRole("button", { name: /^Queue/ })).toHaveCount(0);
		expect(sent).toEqual([]);
		expect(fixtures.uploads).toHaveLength(0);
		expect(fixtures.submissions).toHaveLength(0);
	});
});

test("a routed uploads answer names the limit in Review", async ({ page }) => {
	test.setTimeout(120_000);
	page.setDefaultTimeout(15_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin, fixtures }) => {
		await page.goto(`${origin}/image`);
		await editWith(page, "minimax-h3-image");
		const file = page.getByLabel("Reference image 1", { exact: true });
		await file.setInputFiles(await markedFile("png"));
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./);
		await page.route(
			"**/image/file-review",
			(route) => route.fulfill({ status: 400, json: { error: "uploads", files: 13 } }),
			{ times: 1 },
		);
		const review = page.getByRole("region", { name: "Review request", exact: true });
		await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
		await expect(review.getByRole("status")).toHaveText(uploadLimit(3));
		expect(fixtures.uploads).toHaveLength(0);
		expect(fixtures.submissions).toHaveLength(0);
	});
});
