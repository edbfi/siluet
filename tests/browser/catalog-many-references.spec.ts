import { readFile } from "node:fs/promises";
import { expect, type Locator, type Page } from "@playwright/test";
import sharp from "sharp";
import { d4Acknowledgement } from "../../src/lib/shared/media-catalog/filtering";
import { markedFile, rotatedJpeg } from "../fixtures/local-image";
import { editedPng, signedReference } from "../fixtures/reference-edit";
import { prompt, uploadConsent, withEditStudio } from "./edit-studio-fixture";
import { ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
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
	await page.getByLabel("Model", { exact: true }).selectOption(`poyo:${model}`);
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
		const removed = await ownerRequest(page).post(`${origin}/settings/providers/poyo?/remove`, {
			headers: { origin, accept: "text/html" },
			form: { provider: "poyo" },
		});
		expect(removed.ok()).toBe(true);
		await page.getByRole("link", { name: "Jobs", exact: true }).click();
		await expect(page).toHaveURL(/\/jobs/);
		await page.getByRole("link", { name: "Image Studio", exact: true }).click();
		await expect(page.getByLabel("Model", { exact: true })).toHaveValue("poyo:minimax-h3-image");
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
			(route) =>
				route.fulfill({
					status: 400,
					json: { error: "uploads", provider: "poyo", files: 13, limit: 10 },
				}),
			{ times: 1 },
		);
		const review = page.getByRole("region", { name: "Review request", exact: true });
		await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
		await expect(review.getByRole("status")).toHaveText(uploadLimit(3));
		expect(fixtures.uploads).toHaveLength(0);
		expect(fixtures.submissions).toHaveLength(0);
	});
});

// Ideogram's second-role references (G6b, T7): a source image and up to four reference images,
// each named by its role in the composer, Review, the preview and Jobs.
// Ideogram's schemas take only a lowercase `https?://` scheme, so these links use one.
const link = (index: number) => `https://media.example.com/guide-${index}.png?sig=guide-${index}`;
const sourceGroup = (page: Page) => page.getByRole("group", { name: "Source image", exact: true });
const guideGroup = (page: Page) =>
	page.getByRole("group", { name: "Reference images, up to 4 (optional)", exact: true });
async function useUrl(group: Locator, name: string, value: string) {
	await group.getByText("Use a URL", { exact: true }).last().press("Enter");
	const field = group.getByRole("textbox", { name: `HTTP or HTTPS URL for ${name}` });
	await field.fill(value);
	await field.press("Enter");
}

test("Ideogram's source image and reference images compose in two groups named by role", async ({
	page,
}) => {
	test.setTimeout(120_000);
	page.setDefaultTimeout(15_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin, fixtures }) => {
		const sent = reviewsAndQueues(page);
		await page.goto(`${origin}/image`);
		await page.getByLabel("Model", { exact: true }).selectOption("poyo:ideogram-v4.6-edit");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		await expect(sourceGroup(page)).toBeVisible();
		await expect(guideGroup(page)).toContainText("Reference images guide the style or content.");
		await expect(guideGroup(page)).toContainText(
			"Poyo.ai does not say whether the order of reference images matters.",
		);
		// The two first slots have their own accessible names.
		await expect(page.getByLabel("Source image", { exact: true })).toBeVisible();
		await expect(page.getByLabel("Reference image 1", { exact: true })).toBeVisible();
		await useUrl(sourceGroup(page), "source image", link(1));
		await useUrl(guideGroup(page), "reference image 1", link(2));
		await useUrl(guideGroup(page), "reference image 2", link(3));
		// One identity counter: every filled slot has its own letter.
		const letter = (group: Locator, name: string) =>
			group.getByRole("strong").filter({ hasText: name });
		await expect(letter(sourceGroup(page), "Reference A")).toBeVisible();
		await expect(letter(guideGroup(page), "Reference B")).toBeVisible();
		await expect(letter(guideGroup(page), "Reference C")).toBeVisible();
		await guideGroup(page)
			.getByRole("button", { name: "Move up reference image 2", exact: true })
			.press("Enter");
		await expect(page.getByText("Reference C is now reference image 1 of 2.")).toBeVisible();
		await expect(
			guideGroup(page).getByRole("button", { name: /^Reference image \d+$/ }),
		).toHaveCount(3);
		// A guide the draft refuses names its role.
		await guideGroup(page)
			.getByRole("button", { name: "Remove reference image 2", exact: true })
			.press("Enter");
		await useUrl(
			guideGroup(page),
			"reference image 2",
			"https://upload-placeholder.example.org/x.png",
		);
		await expect(guideGroup(page)).toContainText(
			"Reference image 2. Enter a public HTTP or HTTPS URL without a username or password.",
		);
		await guideGroup(page)
			.getByRole("button", { name: "Remove reference image 2", exact: true })
			.press("Enter");
		// The same URL as the source and a guide is one cross-role repeat.
		await useUrl(guideGroup(page), "reference image 2", link(1));
		const review = page.getByRole("region", { name: "Review request", exact: true });
		await expect(sourceGroup(page)).toContainText("Reference image 2 repeats the source image.");
		await expect(review.getByRole("status")).toContainText(
			"Reference image 2 repeats the source image.",
		);
		await guideGroup(page)
			.getByRole("button", { name: "Remove reference image 2", exact: true })
			.press("Enter");
		// Review lists each slot by role, and states the guides' order caveat.
		await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
		const media = review.getByRole("list").first();
		await expect(media).toContainText("Source image (A) · ");
		await expect(media).toContainText("Reference image 1 (C) · ");
		await expect(review.locator("[data-studio-guides-order]")).toHaveText(
			"Poyo.ai does not say whether the order of reference images matters.",
		);
		// The draft and both lists survive a round trip through Jobs.
		await page.getByRole("link", { name: "Jobs", exact: true }).click();
		await expect(page).toHaveURL(/\/jobs/);
		await page.getByRole("link", { name: "Image Studio", exact: true }).click();
		await expect(page.getByLabel("Model", { exact: true })).toHaveValue("poyo:ideogram-v4.6-edit");
		await expect(letter(sourceGroup(page), "Reference A")).toBeVisible();
		await expect(letter(guideGroup(page), "Reference C")).toBeVisible();
		await expect(
			guideGroup(page).getByRole("button", { name: /^Reference image \d+$/ }),
		).toHaveCount(2);
		expect(sent).toEqual(["/image/review"]);
		expect(fixtures.uploads).toHaveLength(0);
		expect(fixtures.submissions).toHaveLength(0);
	});
});

test("a local source and a rotated local guide: role names in preview, disclosure, uploads, Retry and Jobs", async ({
	page,
}) => {
	test.setTimeout(150_000);
	page.setDefaultTimeout(20_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin, fixtures }) => {
		await page.goto(`${origin}/image`);
		await page.getByLabel("Model", { exact: true }).selectOption("poyo:ideogram-v4.6-edit");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		const source = page.getByLabel("Source image", { exact: true });
		const guide = page.getByLabel("Reference image 1", { exact: true });
		// A guide attached while the source slot is still empty shows its own local copy.
		await guide.setInputFiles({
			name: "sideways.jpg",
			mimeType: "image/jpeg",
			buffer: await rotatedJpeg(),
		});
		await expect(guide).toHaveAccessibleDescription(/Cleaned copy ready\./);
		await source.setInputFiles(await markedFile("png", 1));
		await useUrl(guideGroup(page), "reference image 2", link(2));
		await expect(source).toHaveAccessibleDescription(/Cleaned copy ready\./);
		await expect(guide).toHaveAccessibleDescription(/Cleaned copy ready\./);
		// The preview names the slot it shows.
		await page.getByRole("button", { name: "Preview source image", exact: true }).press("Enter");
		await expect(page.getByRole("img", { name: "Source image", exact: true })).toBeVisible();
		await page
			.getByRole("button", { name: "Preview reference image 1", exact: true })
			.press("Enter");
		await expect(page.getByRole("img", { name: "Reference image 1", exact: true })).toBeVisible();

		const review = page.getByRole("region", { name: "Review request", exact: true });
		await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
		await expect(review.getByRole("list", { name: "Provider disclosure" })).toContainText(
			"re-encoded the JPEG of reference image 1 once at quality 95",
		);
		await expect(
			review.getByRole("heading", { name: "Local copy · source image", exact: true }),
		).toBeVisible();
		await expect(
			review.getByRole("heading", { name: "Local copy · reference image 1", exact: true }),
		).toBeVisible();
		await review.getByRole("tab", { name: "Outgoing request" }).click();
		await expect(review.getByText("Upload first · source image", { exact: true })).toBeVisible();
		await expect(
			review.getByText("Upload then · reference image 1", { exact: true }),
		).toBeVisible();
		const body = review.getByRole("region", { name: "JSON request body" });
		await expect(body).toContainText("[hosted upload URL for the source image]");
		await expect(body).toContainText("[hosted upload URL for reference image 1]");
		await expect(body).toContainText("[remote URL hidden]");
		await review.getByRole("tab", { name: "Review" }).click();
		await review.getByLabel(d4Acknowledgement("both"), { exact: true }).check();
		await review.getByRole("checkbox", { name: /unknown cost of this request/ }).check();
		// A lost Queue answer keeps the body for Retry, whose 413 names the slot's role.
		await page.route("**/image/file-queue", (route) => route.abort(), { times: 1 });
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		await queue.press("Enter");
		const retry = review.getByRole("button", { name: "Retry", exact: true });
		await expect(retry).toBeVisible();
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
						position: 2,
					},
				}),
			{ times: 1 },
		);
		await retry.press("Enter");
		await expect(
			review.getByText(
				"Poyo.ai accepts files up to 10.0 MB; the cleaned copy in reference image 1 is 12.0 MB. Export a smaller image.",
			),
		).toBeVisible();
		expect(fixtures.uploads).toHaveLength(0);
		// A fresh claim after the refused Retry requires a new Review and consent.
		await expect(retry).toHaveCount(0);
		await expect(queue).toBeDisabled();
		await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
		await review.getByLabel(d4Acknowledgement("both"), { exact: true }).check();
		await review.getByRole("checkbox", { name: /unknown cost of this request/ }).check();
		await queue.press("Enter");
		await viewQueuedJob(page);
		const job = page.getByRole("article").first();
		await expect(job.getByRole("link", { name: "Open saved image" })).toBeVisible({
			timeout: 30_000,
		});
		await expect(job).toContainText("1 source image · 2 reference images · 2 files");
		const uploads = job.getByRole("list", { name: "File uploads" });
		await expect(uploads).toContainText("Source image · ");
		await expect(uploads).toContainText("Reference image 1 · ");
		expect(fixtures.uploads).toHaveLength(2);
		expect(fixtures.submissions).toHaveLength(1);
		expect(fixtures.submissions[0]).toMatchObject({
			model: "ideogram-v4.6-edit",
			input: {
				image_urls: [fixtures.hostedFor(1)],
				reference_image_urls: [fixtures.hostedFor(2), link(2)],
			},
		});
	});
});

test("a guide Siluet cannot stage keeps the draft out of Queue, like a reference", async ({
	page,
}) => {
	test.setTimeout(90_000);
	page.setDefaultTimeout(15_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin, fixtures }) => {
		const sent = reviewsAndQueues(page);
		await page.goto(`${origin}/image`);
		await page.getByLabel("Model", { exact: true }).selectOption("poyo:ideogram-v4.6-edit");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		await useUrl(sourceGroup(page), "source image", link(1));
		const webp = await sharp({
			create: { width: 8, height: 8, channels: 3, background: { r: 1, g: 2, b: 3 } },
		})
			.webp()
			.toBuffer();
		await page
			.getByLabel("Reference image 1", { exact: true })
			.setInputFiles({ name: "guide.webp", mimeType: "image/webp", buffer: webp });
		const review = page.getByRole("region", { name: "Review request", exact: true });
		await expect(review.getByRole("status")).toContainText(
			"Other formats stay available for offline Review.",
		);
		await expect(review.getByRole("button", { name: "Review request" })).toHaveCount(0);
		expect(sent).toEqual([]);
		expect(fixtures.submissions).toHaveLength(0);
	});
});

// Built-app journeys (G6b, T9): from Queue to a verified Save, an offline reopen and the original
// bytes downloaded, on fixtures only.
async function downloaded(page: Page) {
	const link = page.getByRole("link", { name: "Download image", exact: true });
	const [file] = await Promise.all([page.waitForEvent("download"), link.press("Enter")]);
	return readFile(await file.path());
}
async function reopenOffline(
	page: Page,
	origin: string,
	gallery: string,
	restart: () => Promise<unknown>,
	newSession: () => Promise<void>,
	calls: () => number,
) {
	await restart();
	await newSession();
	const removed = await ownerRequest(page).post(`${origin}/settings/providers/poyo?/remove`, {
		headers: { origin, accept: "text/html" },
		form: { provider: "poyo" },
	});
	expect(removed.ok()).toBe(true);
	const before = calls();
	await page.goto(origin + gallery);
	await expect(page.getByText("PNG · ")).toBeVisible();
	expect(await downloaded(page)).toEqual(editedPng);
	expect(calls()).toBe(before);
}

test("minimax queues 16 references with files at 11 and 16, saves, reopens offline and downloads the original", async ({
	page,
}) => {
	test.setTimeout(180_000);
	page.setDefaultTimeout(20_000);
	await withEditStudio(
		page,
		"poyo",
		"completed",
		async ({ origin, fixtures, restart, newSession, assertPrivate }) => {
			await page.goto(`${origin}/image`);
			await editWith(page, "minimax-h3-image");
			for (let slot = 1; slot <= 16; slot++)
				if (slot === 11 || slot === 16)
					await page
						.getByLabel(`Reference image ${slot}`, { exact: true })
						.setInputFiles(await markedFile("png", slot));
				else await chooseUrl(page, slot, url(slot));
			for (const slot of [11, 16])
				await expect(
					page.getByLabel(`Reference image ${slot}`, { exact: true }),
				).toHaveAccessibleDescription(/Cleaned copy ready\./);
			const review = page.getByRole("region", { name: "Review request", exact: true });
			await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
			await review.getByLabel(d4Acknowledgement("both"), { exact: true }).check();
			await review.getByRole("checkbox", { name: /unknown cost of this request/ }).check();
			await review.getByRole("button", { name: "Queue 1 request" }).press("Enter");
			await viewQueuedJob(page);
			const open = page.getByRole("article").getByRole("link", { name: "Open saved image" });
			await expect(open).toBeVisible({ timeout: 60_000 });
			// Two uploads, then one POST with every reference in its slot.
			expect(fixtures.uploads).toHaveLength(2);
			expect(fixtures.submissions).toHaveLength(1);
			const sent = Array.from({ length: 16 }, (_, index) =>
				index === 10
					? fixtures.hostedFor(1)
					: index === 15
						? fixtures.hostedFor(2)
						: url(index + 1),
			);
			expect(fixtures.submissions[0]).toMatchObject({
				model: "minimax-h3-image",
				input: { image_urls: sent },
			});
			expect(fixtures.submissions[0]).not.toHaveProperty("input.enable_safety_checker");
			const gallery = (await open.getAttribute("href")) ?? "";
			await assertPrivate();
			await reopenOffline(
				page,
				origin,
				gallery,
				restart,
				newSession,
				() => fixtures.requests.length,
			);
			expect(fixtures.submissions).toHaveLength(1);
		},
	);
});

test("ToAPIs H3 uploads eleven local images among sixteen references, saves and reopens offline", async ({
	page,
}) => {
	test.setTimeout(150_000);
	page.setDefaultTimeout(10_000);
	const model = "minimax-h3-image";
	await withEditStudio(
		page,
		"toapis",
		"completed",
		async ({ origin, fixtures, restart, newSession }) => {
			await page.goto(`${origin}/image`);
			await page.getByLabel("Model", { exact: true }).selectOption(`toapis:${model}`);
			await page.getByLabel("Operation", { exact: true }).selectOption("reference-image-edit");
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
			await page.getByLabel("Output format", { exact: true }).selectOption("png");
			const links: string[] = [];
			for (let slot = 1; slot <= 16; slot++) {
				if (slot % 3 === 0) {
					await chooseUrl(page, slot, url(slot));
					links.push(url(slot));
					continue;
				}
				const buffer = await sharp({
					create: { width: 128 + slot, height: 128, channels: 3, background: "#225588" },
				})
					.png()
					.toBuffer();
				const input = page.getByLabel(`Reference image ${slot}`, { exact: true });
				await input.setInputFiles({ name: `local-${slot}.png`, mimeType: "image/png", buffer });
				await expect(input).toHaveAccessibleDescription(/Cleaned copy ready/);
				links.push(fixtures.hostedFor(slot - Math.floor(slot / 3)));
			}
			const review = page.getByRole("region", { name: "Review request", exact: true });
			await review.getByRole("button", { name: "Review request", exact: true }).click();
			await expect(
				review.getByRole("button", { name: "Queue 1 request" }),
			).toHaveAccessibleDescription(
				/Up to 12 potentially billable requests: 11 uploads and one edit/,
			);
			await uploadConsent(page).check();
			await expect(review.getByRole("button", { name: "Queue 1 request" })).toBeDisabled();
			await review
				.getByRole("checkbox", { name: "I accept the unknown cost of this request.", exact: true })
				.check();
			await review.getByRole("button", { name: "Queue 1 request" }).click();
			await viewQueuedJob(page);
			const saved = page.getByRole("link", { name: "Open saved image" });
			await expect(saved).toBeVisible({ timeout: 30_000 });
			expect(fixtures.uploads).toHaveLength(11);
			expect(fixtures.submissions).toHaveLength(1);
			expect(fixtures.submissions[0]).toMatchObject({
				model,
				image_urls: links,
				n: 1,
				disable_nsfw: false,
			});
			const gallery = await saved.getAttribute("href");
			await fixtures.stop();
			await restart();
			await newSession();
			const before = fixtures.requests.length;
			await page.goto(origin + gallery);
			expect(await downloaded(page)).toEqual(editedPng);
			expect(fixtures.requests.length).toBe(before);
		},
		undefined,
		[model, "doubao-seedream-5-5"],
	);
});

test("ToAPIs Gemini uploads one local reference and saves the edit", async ({ page }) => {
	test.setTimeout(120_000);
	page.setDefaultTimeout(15_000);
	const model = "gemini-2.5-flash-image-preview";
	await withEditStudio(
		page,
		"toapis",
		"completed",
		async ({ origin, fixtures }) => {
			await page.goto(`${origin}/image`);
			await page.getByLabel("Model", { exact: true }).selectOption(`toapis:${model}`);
			await page.getByLabel("Operation", { exact: true }).selectOption("reference-image-edit");
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
			const input = page.getByLabel("Reference image 1", { exact: true });
			await input.setInputFiles(await markedFile("png"));
			await expect(input).toHaveAccessibleDescription(/Cleaned copy ready/);
			const review = page.getByRole("region", { name: "Review request", exact: true });
			await review.getByRole("button", { name: "Review request", exact: true }).click();
			const queue = review.getByRole("button", { name: "Queue 1 request" });
			await uploadConsent(page).check();
			await expect(queue).toBeDisabled();
			await review
				.getByRole("checkbox", { name: "I accept the unknown cost of this request.", exact: true })
				.check();
			await queue.click();
			await viewQueuedJob(page);
			await expect(page.getByRole("link", { name: "Open saved image" })).toBeVisible({
				timeout: 30000,
			});
			expect(fixtures.uploads).toHaveLength(1);
			expect(fixtures.submissions).toHaveLength(1);
			expect(fixtures.submissions[0]).toMatchObject({
				model,
				image_urls: [fixtures.hostedFor(1)],
				n: 1,
			});
		},
		undefined,
		[model, "doubao-seedream-5-5"],
	);
});

test("ToAPIs Kling Review names the references in provider order", async ({ page }) => {
	test.setTimeout(120_000);
	page.setDefaultTimeout(15_000);
	const model = "kling-image-4.0";
	await withEditStudio(
		page,
		"toapis",
		"completed",
		async ({ origin, fixtures }) => {
			await page.goto(`${origin}/image`);
			await page.getByLabel("Model", { exact: true }).selectOption(`toapis:${model}`);
			await page.getByLabel("Operation", { exact: true }).selectOption("reference-image-edit");
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
			await chooseUrl(page, 1, url(1));
			const review = page.getByRole("region", { name: "Review request", exact: true });
			await review.getByRole("button", { name: "Review request", exact: true }).click();
			await expect(review).toContainText("ToAPIs uses the references in this order.");
			await expect(review).toContainText("@image_1, @image_2");
			expect(fixtures.submissions).toHaveLength(0);
		},
		undefined,
		[model, "doubao-seedream-5-5"],
	);
});

test("ideogram-v4.6-edit queues a local guide, saves, reopens offline, and Jobs names its role", async ({
	page,
}) => {
	test.setTimeout(180_000);
	page.setDefaultTimeout(20_000);
	await withEditStudio(
		page,
		"poyo",
		"completed",
		async ({ origin, fixtures, restart, newSession, assertPrivate }) => {
			await page.goto(`${origin}/image`);
			await page.getByLabel("Model", { exact: true }).selectOption("poyo:ideogram-v4.6-edit");
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
			await useUrl(sourceGroup(page), "source image", link(1));
			const guide = page.getByLabel("Reference image 1", { exact: true });
			await guide.setInputFiles(await markedFile("png", 3));
			await expect(guide).toHaveAccessibleDescription(/Cleaned copy ready\./);
			const review = page.getByRole("region", { name: "Review request", exact: true });
			await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
			await expect(
				review.getByText(/ideogram-v4\.6-edit is verified on Poyo\.ai for second-role reference\./),
			).toBeVisible();
			await review.getByLabel(d4Acknowledgement("both"), { exact: true }).check();
			await review.getByRole("checkbox", { name: /unknown cost of this request/ }).check();
			await review.getByRole("button", { name: "Queue 1 request" }).press("Enter");
			await viewQueuedJob(page);
			const job = page.getByRole("article").first();
			const open = job.getByRole("link", { name: "Open saved image" });
			await expect(open).toBeVisible({ timeout: 60_000 });
			await expect(job).toContainText("1 source image · 1 reference image · 1 file");
			await expect(job.getByRole("list", { name: "File uploads" })).toContainText(
				"Reference image 1 · ",
			);
			expect(fixtures.uploads).toHaveLength(1);
			expect(fixtures.submissions).toHaveLength(1);
			expect(fixtures.submissions[0]).toMatchObject({
				model: "ideogram-v4.6-edit",
				input: { image_urls: [link(1)], reference_image_urls: [fixtures.hostedFor(1)] },
			});
			const gallery = (await open.getAttribute("href")) ?? "";
			await assertPrivate();
			await reopenOffline(
				page,
				origin,
				gallery,
				restart,
				newSession,
				() => fixtures.requests.length,
			);
			expect(fixtures.submissions).toHaveLength(1);
		},
	);
});

// Since 2026-12-09 the rate comes from each public model guide; the preview's lists none.
for (const [model, rate] of [
	[
		"gemini-3-pro-image-official",
		"ToAPIs' public model guide lists $0.014 per executed search query",
	],
	[
		"gemini-3.1-flash-image-preview",
		"ToAPIs bills each executed search query but publishes no rate",
	],
] as const)
	test(`ToAPIs ${model} Review explains search billing and still requires unknown-cost consent`, async ({
		page,
	}) => {
		await withEditStudio(
			page,
			"toapis",
			"completed",
			async ({ origin, fixtures }) => {
				const before = fixtures.requests.length;
				await page.goto(`${origin}/image`);
				await page.getByLabel("Model", { exact: true }).selectOption(`toapis:${model}`);
				await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
				const grounding = page.getByLabel(/^grounding$/i);
				const review = page.getByRole("region", { name: "Review request", exact: true });
				const price = review.locator("[data-studio-price]");
				// Changing the draft selects its own billing terms even without a connection.
				await page.context().setOffline(true);
				try {
					await grounding.selectOption("web");
					await expect(price).toContainText(rate);
					await grounding.selectOption("none");
					await expect(price).not.toContainText(rate);
					await grounding.selectOption("web");
					await expect(price).toContainText(rate);
				} finally {
					await page.context().setOffline(false);
				}
				await review.getByRole("button", { name: "Review request", exact: true }).click();
				await expect(price).toContainText(rate);
				await expect(price).toContainText("up to 4 queries at submission");
				await expect(price).toContainText("refunds unused queries at settlement");
				await expect(
					review.getByRole("checkbox", { name: /accept the unknown cost/ }),
				).toBeVisible();
				await expect(review.getByRole("button", { name: "Queue 1 request" })).toBeDisabled();
				expect(fixtures.requests.length).toBe(before);
			},
			undefined,
			[model, "doubao-seedream-5-5"],
		);
	});

test("Ideogram localized edit sends only reviewed links and reopens its saved image offline", async ({
	page,
}) => {
	test.setTimeout(120_000);
	page.setDefaultTimeout(15_000);
	await withEditStudio(
		page,
		"poyo",
		"completed",
		async ({ origin, fixtures, restart, newSession, assertPrivate }) => {
			await page.goto(`${origin}/image`);
			await page.setViewportSize({ width: 320, height: 760 });
			await page.getByLabel("Model", { exact: true }).selectOption("poyo:ideogram-v4.6-edit");
			const operation = page.getByLabel("Operation", { exact: true });
			for (let i = 1; i <= 4; i++)
				await useUrl(guideGroup(page), `reference image ${i}`, link(i + 3));
			const localized = operation.getByRole("option", { name: "Localized mask edit" });
			await expect(localized).toBeDisabled();
			await page
				.getByRole("button", { name: "Clear attachments and switch to localized mask edit" })
				.click();
			await expect(operation).toHaveValue("localized-mask-image-edit");
			await expect(page.getByText("Add a public image URL.", { exact: true })).toBeVisible();
			await expect(operation).toBeFocused();
			await expect(page.locator('input[type="file"]')).toHaveCount(0);
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
			const pair = page.getByRole("group", { name: "Source image and mask", exact: true });
			await useUrl(pair, "source image", link(1));
			await useUrl(pair, "mask", link(2));
			await expect(
				page.getByText("Reference URL hidden in preview.", { exact: true }),
			).toBeVisible();
			await expect(pair.getByRole("button", { name: "Remove source image" })).toBeDisabled();
			await expect(pair.getByRole("button", { name: /^Move/ })).toHaveCount(0);
			const guides = page.getByRole("group", { name: "Guides, up to 3 (optional)", exact: true });
			await useUrl(guides, "guide 1", link(3));
			const review = page.getByRole("region", { name: "Review request", exact: true });
			await review.getByRole("button", { name: "Review request", exact: true }).click();
			await expect(review).toContainText("whole image");
			await expect(review).toContainText("Localized mask edits were verified offline");
			await expect(review).not.toContainText("before upload");
			await expect(review).toContainText("Guide 1");
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
				320,
			);
			await expect(review).toContainText("full link");
			await expect(review).not.toContainText("?sig=");
			const queue = review.getByRole("button", { name: "Queue 1 request" });
			await review.getByLabel(d4Acknowledgement("both"), { exact: true }).check();
			await expect(queue).toBeDisabled();
			await review.getByRole("checkbox", { name: /unknown cost of this request/ }).check();
			await queue.click();
			await viewQueuedJob(page);
			const job = page.getByRole("article").first();
			const open = job.getByRole("link", { name: "Open saved image" });
			await expect(open).toBeVisible({ timeout: 30_000 });
			await expect(job).toContainText("Mask");
			await expect(job).toContainText("Guide 1");
			expect(fixtures.uploads).toHaveLength(0);
			expect(fixtures.submissions).toEqual([
				{
					model: "ideogram-v4.6-edit",
					input: {
						prompt,
						quality: "medium",
						n: 1,
						size: "auto",
						edit_precision: "high",
						context_window: "auto",
						image_urls: [link(1)],
						mask_url: link(2),
						reference_image_urls: [link(3)],
					},
				},
			]);
			const gallery = await open.getAttribute("href");
			await assertPrivate();
			await reopenOffline(
				page,
				origin,
				gallery ?? "",
				restart,
				newSession,
				() => fixtures.requests.length,
			);
			expect(fixtures.submissions).toHaveLength(1);
		},
	);
});
