import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { d4Disclosure } from "../../src/lib/shared/media-catalog/filtering";
import { markedFile } from "../fixtures/local-image";
import { providerFixtureKeys } from "../fixtures/provider-connections";
import { editedImagePath, editedPng, signedReference } from "../fixtures/reference-edit";
import { chooseUrl, jpeg, prompt, uploadConsent, withEditStudio } from "./edit-studio-fixture";
import { installMuseTask } from "./muse-fixture";
import { ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

const model = "muse-image";
const successor = "muse-image-2";
const models = [model, successor];

async function checkSavedImage(page: Page) {
	await expect(page.getByText("PNG · ")).toBeVisible();
	await expect(page.getByRole("img", { name: /Saved image from job/ })).toHaveAttribute(
		"src",
		/^blob:/,
	);
	const downloading = page.waitForEvent("download");
	await page.getByRole("link", { name: "Download image", exact: true }).click();
	expect(await readFile(await (await downloading).path())).toEqual(editedPng);
}

async function saveMuseImage2(page: Page, operation: "text-to-image" | "reference-image-edit") {
	test.setTimeout(60_000);
	const edit = operation === "reference-image-edit";
	const text = edit ? 'Light @Image1  like @Image2.\nKeep "@image1" on the sign.' : prompt;
	const guidance = /@Image1 through @Image20 in the order shown\. The tags are case-sensitive\./;
	await withEditStudio(
		page,
		"toapis",
		"completed",
		async ({ origin, fixtures, restart, assertPrivate, assertOneSubmission }) => {
			const before = fixtures.requests.length;
			await page.goto(`${origin}/image`);
			await page.getByLabel("Model", { exact: true }).selectOption(`toapis:${successor}`);
			const mode = page.getByLabel("Operation", { exact: true });
			await expect(mode).toHaveValue("text-to-image");
			if (edit) await mode.selectOption(operation);
			const size = page.getByLabel("Size", { exact: true });
			await expect(size).toHaveValue("1:1");
			await expect(page.getByLabel("Resolution", { exact: true })).toHaveValue("2K");
			const field = page.getByRole("textbox", { name: "Prompt", exact: true });
			await field.fill(`  ${text}  `);
			const references = page.getByRole("group", { name: "Reference images" });
			if (edit) {
				await expect(references).toContainText("Queue supports 1–20 references in order");
				await expect(references.getByText(guidance)).toBeVisible();
				await chooseUrl(page, 1, signedReference);
				const second = page.getByLabel("Reference image 2", { exact: true });
				await second.setInputFiles(await markedFile("png"));
				await expect(second).toHaveAccessibleDescription(/Cleaned copy ready/);
				await expect(size).toHaveValue("1:1");
				await page.getByRole("button", { name: "Move up reference image 2" }).press("Enter");
				await expect(field).toHaveValue(`  ${text}  `);
				await expect(size).toHaveValue("4:3");
			} else await expect(references).toHaveCount(0);
			const review = page.getByRole("region", { name: "Review request" });
			await review.getByRole("button", { name: "Review request" }).click();
			await expect(review).toContainText(d4Disclosure("toapis"));
			await expect(review.locator("[data-studio-contract]")).toContainText(
				/2026-12-23 .*75629e9.*minimax-h3-image/,
			);
			const consent = review.getByLabel("I accept the unknown cost of this request.");
			const queue = review.getByRole("button", { name: "Queue 1 request" });
			await expect(consent).not.toBeChecked();
			await expect(queue).toBeDisabled();
			await consent.check();
			if (edit) {
				await expect(review.getByText(guidance)).toBeVisible();
				await expect(review.locator("[data-studio-reference-file-limit]")).toHaveText(
					"ToAPIs accepts prepared uploads up to 30 MB each. Siluet does not check linked images. ToAPIs gives no file limits for this model.",
				);
				await expect(uploadConsent(page)).not.toBeChecked();
				await expect(queue).toBeDisabled();
				await uploadConsent(page).check();
			}
			await expect(queue).toBeEnabled();
			expect(fixtures.requests).toHaveLength(before);
			await queue.click();
			await viewQueuedJob(page);
			const saved = page.getByRole("link", { name: "Open saved image" });
			await expect(saved).toBeVisible({ timeout: 20_000 });
			const gallery = await saved.getAttribute("href");
			expect(gallery).toMatch(/^\/gallery\//);
			assertOneSubmission();
			expect(fixtures.uploads).toHaveLength(edit ? 1 : 0);
			expect(fixtures.submissions).toEqual([
				{
					model: successor,
					prompt: text,
					resolution: "2K",
					size: edit ? "4:3" : "1:1",
					n: 1,
					disable_nsfw: false,
					...(edit && { image_urls: [fixtures.hostedFor(1), signedReference] }),
				},
			]);
			expect(fixtures.mediaStatuses).toEqual([200]);
			await assertPrivate();
			await fixtures.stop();
			await restart();
			await page.goto(origin + gallery);
			await checkSavedImage(page);
			await assertPrivate();
		},
		undefined,
		models,
		{ provider: { taskModel: successor } },
	);
}

for (const operation of ["text-to-image", "reference-image-edit"] as const) {
	test(`ToAPIs Muse Image 2 saves ${operation} after unknown-cost consent`, async ({ page }) => {
		await saveMuseImage2(page, operation);
	});

	test(`ToAPIs holds Muse Image while an earlier ${operation} saves once`, async ({ page }) => {
		test.setTimeout(60_000);
		await withEditStudio(
			page,
			"toapis",
			"completed",
			async ({ origin, fixtures, restart, assertPrivate, post }) => {
				const before = fixtures.requests.length;
				await page.goto(`${origin}/image`);
				await page.getByLabel("Model", { exact: true }).selectOption(`toapis:${model}`);
				const panel = page.getByRole("region", { name: "Review request" });
				await expect(panel.getByRole("status")).toContainText("availability is unconfirmed");
				await expect(page.getByRole("button", { name: /^Queue/ })).toHaveCount(0);
				await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveCount(0);
				expect(fixtures.requests).toHaveLength(before);
				const task = "toapis-reference-edit-fixture-1";
				fixtures.statusPaths.push(`/toapis/status/${task}`);
				const prior = await restart((directory) => installMuseTask(directory, operation, task));
				if (!prior) throw Error("Missing historical Muse task");
				await page.goto(`${origin}/jobs/${prior.id}`);
				ownerRequest(page).reset();
				expect((await post("/image/review", prior.request)).status()).toBe(400);
				expect((await post("/image/queue", prior.unused)).status()).toBe(409);
				expect(
					(await post("/image/queue", { ...prior.click, acceptUnknown: false })).status(),
				).toBe(400);
				const gallery = `/gallery/${prior.id}`;
				await expect(page.getByRole("link", { name: "Open saved image" })).toHaveAttribute(
					"href",
					gallery,
					{ timeout: 20_000 },
				);
				expect(fixtures.uploads).toEqual([]);
				expect(fixtures.submissions).toEqual([]);
				expect(fixtures.requests.slice(before)).toEqual([
					{ path: fixtures.statusPaths[0], method: "GET", key: providerFixtureKeys.toapis },
					{ path: editedImagePath, method: "GET", key: null },
				]);
				await assertPrivate();
				await fixtures.stop();
				await restart();
				await page.goto(origin + gallery);
				ownerRequest(page).reset();
				const replay = await post("/image/queue", prior.click);
				expect(replay.status()).toBe(200);
				expect(await replay.json()).toEqual({ jobId: prior.id });
				await checkSavedImage(page);
				await assertPrivate();
			},
			undefined,
			models,
			{ provider: { taskModel: model } },
		);
	});
}

test("ToAPIs Muse Image 2 signs Auto and restores it as an explicit choice after refusal", async ({
	page,
}) => {
	await withEditStudio(
		page,
		"toapis",
		"rejected",
		async ({ origin, fixtures }) => {
			await page.goto(`${origin}/image`);
			await page.getByLabel("Model", { exact: true }).selectOption(`toapis:${successor}`);
			const size = page.getByLabel("Size", { exact: true });
			const resolution = page.getByLabel("Resolution", { exact: true });
			const field = page.getByRole("textbox", { name: "Prompt", exact: true });
			const review = page.getByRole("region", { name: "Review request" });
			const open = review.getByRole("button", { name: "Review request" });
			const consent = review.getByLabel("I accept the unknown cost of this request.");
			const queue = review.getByRole("button", { name: "Queue 1 request" });
			const note = review.getByText(/With Auto, ToAPIs may choose the shape even with references/);
			await field.fill(prompt);
			await size.selectOption("auto");
			await open.click();
			await expect(review.getByRole("tab", { name: "Outgoing request" })).toHaveAttribute(
				"aria-selected",
				"false",
			);
			await expect(note).toBeVisible();
			await expect(review.getByText("Requested size Auto. Billing tier 2K.")).toBeVisible();
			await consent.check();
			await size.selectOption("1:1");
			await open.click();
			await expect(note).toHaveCount(0);
			await expect(consent).not.toBeChecked();
			await page.getByLabel("Operation", { exact: true }).selectOption("reference-image-edit");
			await field.fill(prompt);
			await chooseUrl(page, 1, signedReference);
			await size.selectOption("auto");
			await resolution.selectOption("1K");
			await expect(size).toHaveValue("auto");
			await open.click();
			await expect(note).toBeVisible();
			await expect(review.getByText("Requested size Auto. Billing tier 1K.")).toBeVisible();
			await consent.check();
			await queue.click();
			await viewQueuedJob(page);
			await page.getByRole("link", { name: "Run again", exact: true }).click();
			await expect(
				page.getByText("Attach the files or links again.", { exact: false }),
			).toBeVisible();
			await expect(size).toHaveValue("auto");
			await expect(resolution).toHaveValue("1K");
			await page
				.getByLabel("Reference image 1", { exact: true })
				.setInputFiles(await jpeg(300, 400, true));
			const match = page.getByRole("button", { name: /^Use 3:4, closest/ });
			await expect(match).toBeVisible();
			await expect(size).toHaveValue("auto");
			await open.click();
			await expect(consent).not.toBeChecked();
			await expect(uploadConsent(page)).not.toBeChecked();
			await consent.check();
			await uploadConsent(page).check();
			await match.click();
			await expect(size).toHaveValue("3:4");
			await expect(resolution).toHaveValue("1K");
			await open.click();
			await expect(consent).not.toBeChecked();
			await expect(uploadConsent(page)).not.toBeChecked();
			await expect(queue).toBeDisabled();
			expect(fixtures.uploads).toEqual([]);
			expect(fixtures.submissions).toEqual([
				{
					model: successor,
					prompt,
					resolution: "1K",
					size: "auto",
					n: 1,
					disable_nsfw: false,
					image_urls: [signedReference],
				},
			]);
		},
		undefined,
		models,
		{ provider: { taskModel: successor } },
	);
});

test("ToAPIs Muse Image 2 can cancel then queue twenty local references in order", async ({
	page,
}) => {
	test.setTimeout(150_000);
	const stage = Promise.withResolvers<void>();
	const receipt = Promise.withResolvers<void>();
	const text = 'Light @Image20 like @Image1. Keep "@image20" on the sign.';
	await withEditStudio(
		page,
		"toapis",
		"rejected",
		async ({ origin, fixtures, assertPrivate }) => {
			await page.goto(`${origin}/settings/privacy`);
			const save = page.getByRole("switch", { name: "Save prompts" });
			await save.click();
			await page.getByRole("button", { name: "Turn off and delete" }).click();
			await expect(save).not.toBeChecked();
			await page.goto(`${origin}/image`);
			await page.getByLabel("Model", { exact: true }).selectOption(`toapis:${successor}`);
			await page.getByLabel("Operation", { exact: true }).selectOption("reference-image-edit");
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(text);
			const size = page.getByLabel("Size", { exact: true });
			await size.selectOption("auto");
			const image = (n: number) => page.getByLabel(`Reference image ${n}`, { exact: true });
			for (let n = 1; n < 20; n++) {
				await image(n).setInputFiles(await jpeg(128 + n, 128));
				await expect(image(n)).toHaveAccessibleDescription(/Cleaned copy ready/);
			}
			await page.route("**/image/files/*", async (route) => {
				if (route.request().method() === "POST") await stage.promise;
				await route.fallback();
			});
			try {
				await image(20).setInputFiles(await markedFile("png"));
				await expect(
					page.getByRole("progressbar", { name: "Sending to Siluet · Reference image 20" }),
				).toBeVisible();
				await expect(image(21)).toHaveCount(0);
				await expect(size).toHaveValue("auto");
				const review = page.getByRole("region", { name: "Review request" });
				await review.getByRole("button", { name: "Review request" }).click();
				await expect(review.getByRole("tab", { name: "Outgoing request" })).toHaveAttribute(
					"aria-selected",
					"false",
				);
				await expect(review).toContainText("This model takes 1–20 references.");
				await expect(review).toContainText("Use @Image1 through @Image20");
				const queue = review.getByRole("button", { name: "Queue when ready" });
				await expect(queue).toHaveAccessibleDescription(
					/Up to 21 potentially billable requests: 20 uploads and one edit/,
				);
				await review.getByLabel("I accept the unknown cost of this request.").check();
				await expect(queue).toBeDisabled();
				await uploadConsent(page).check();
				await queue.click();
				const activity = page.getByRole("region", { name: "Activity" });
				await expect(activity).toContainText("Preparing files · will queue when ready");
				await activity.getByRole("button", { name: "Cancel" }).click();
				await expect(review).toContainText("Queue cancelled.");
				expect(fixtures.uploads).toEqual([]);
				await queue.click();
				await expect(review).toContainText("Preparing files · will queue when ready");
				stage.resolve();
				await expect(activity).toContainText("Confirming upload · file 20", { timeout: 60_000 });
				const toggle = activity.getByRole("button", { name: /^Activity/ });
				if (await toggle.isVisible()) await toggle.click();
				await expect(activity.getByRole("progressbar")).toBeVisible();
				expect(fixtures.submissions).toEqual([]);
			} finally {
				stage.resolve();
				receipt.resolve();
			}
			await viewQueuedJob(page);
			await expect.poll(() => fixtures.submissions.length, { timeout: 20_000 }).toBe(1);
			expect(fixtures.uploads).toHaveLength(20);
			expect(fixtures.submissions).toEqual([
				{
					model: successor,
					prompt: text,
					resolution: "2K",
					size: "auto",
					n: 1,
					disable_nsfw: false,
					image_urls: Array.from({ length: 20 }, (_, i) => fixtures.hostedFor(i + 1)),
				},
			]);
			await assertPrivate();
		},
		undefined,
		models,
		{
			privateMarkers: [text],
			provider: {
				taskModel: successor,
				beforeUploadReceipt: (n) => (n === 20 ? receipt.promise : Promise.resolve()),
			},
		},
	);
});

test("Muse Image 2 signs exact pixels without a tier and restores the choice without approval", async ({
	page,
}) => {
	await withEditStudio(
		page,
		"toapis",
		"rejected",
		async ({ origin, fixtures }) => {
			await page.goto(`${origin}/image`);
			await page.getByLabel("Model", { exact: true }).selectOption(`toapis:${successor}`);
			await page.getByLabel("Operation", { exact: true }).selectOption("reference-image-edit");
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
			await chooseUrl(page, 1, signedReference);
			const size = page.getByLabel("Size", { exact: true });
			const resolution = page.getByLabel("Resolution", { exact: true });
			const custom = page.getByLabel("Custom size (WIDTHxHEIGHT)", { exact: true });
			const review = page.getByRole("region", { name: "Review request" });
			const open = review.getByRole("button", { name: "Review request" });
			const consent = review.getByLabel("I accept the unknown cost of this request.");
			const queue = review.getByRole("button", { name: "Queue 1 request" });
			await resolution.selectOption("1K");
			await size.selectOption("custom");
			await expect(page.locator("[data-option-status]")).toContainText(
				"Resolution left out for a custom size.",
			);
			await expect(resolution).toHaveCount(0);
			for (const text of ["", " 759x645", "16385x1", "4001x5000"]) {
				await custom.fill(text);
				await expect(custom).toHaveAttribute("aria-invalid", "true");
			}
			await expect(
				page.getByText(
					"Siluet accepts up to 16,384 pixels per edge and 20,000,000 pixels in total.",
				),
			).toBeVisible();
			await custom.fill("759x645");
			await page.getByRole("link", { name: "Jobs", exact: true }).click();
			await expect(page).toHaveURL(`${origin}/jobs`);
			await page.getByRole("link", { name: "Image Studio", exact: true }).click();
			await expect(custom).toHaveValue("759x645");
			await open.click();
			await expect(review.getByText("Requested size 759x645. Billing tier 1K.")).toBeVisible();
			await consent.check();
			await size.selectOption("auto");
			await expect(resolution).toHaveValue("1K");
			await expect(custom).toHaveValue("");
			await expect(page.locator("[data-option-status]")).toContainText(
				"Resolution restored to 1K.",
			);
			await custom.fill("1537x900");
			await open.click();
			await expect(review.getByText("Requested size 1537x900. Billing tier 2K.")).toBeVisible();
			await expect(consent).not.toBeChecked();
			await expect(queue).toBeDisabled();
			await consent.check();
			await queue.click();
			await viewQueuedJob(page);
			expect(fixtures.submissions).toEqual([
				{
					model: successor,
					prompt,
					size: "1537x900",
					n: 1,
					disable_nsfw: false,
					image_urls: [signedReference],
				},
			]);
			await page.getByRole("link", { name: "Run again", exact: true }).click();
			await expect(custom).toHaveValue("1537x900");
			await expect(resolution).toHaveCount(0);
			await page
				.getByLabel("Reference image 1", { exact: true })
				.setInputFiles(await jpeg(300, 400, true));
			const match = page.getByRole("button", { name: /^Use 3:4, closest/ });
			await expect(match).toBeVisible();
			await expect(custom).toHaveValue("1537x900");
			await open.click();
			await expect(consent).not.toBeChecked();
			await expect(uploadConsent(page)).not.toBeChecked();
			await match.click();
			await expect(page.locator("[data-option-status]")).toContainText(
				"Resolution restored to 2K.",
			);
			await expect(custom).toHaveValue("");
			await expect(resolution).toHaveValue("2K");
			await expect(size).toHaveValue("3:4");
			expect(fixtures.uploads).toEqual([]);
		},
		undefined,
		models,
		{ provider: { taskModel: successor } },
	);
});

test("Muse keeps a pending Review when matching finishes before the reply", async ({ page }) => {
	await withEditStudio(
		page,
		"toapis",
		"completed",
		async ({ origin, fixtures }) => {
			await page.goto(`${origin}/image`);
			await page.getByLabel("Model", { exact: true }).selectOption(`toapis:${successor}`);
			await page.getByLabel("Operation", { exact: true }).selectOption("reference-image-edit");
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
			const size = page.getByLabel("Size", { exact: true });
			const stage = Promise.withResolvers<void>();
			await page.route("**/image/files/*", async (route) => {
				if (route.request().method() === "POST") await stage.promise;
				await route.fallback();
			});
			await page.route(
				"**/image/file-review",
				async (route) => {
					const response = await route.fetch();
					stage.resolve();
					await expect(size).toHaveValue("4:3");
					await route.fulfill({ response });
				},
				{ times: 1 },
			);
			const panel = page.getByRole("region", { name: "Review request" });
			try {
				const file = page.getByLabel("Reference image 1", { exact: true });
				await file.setInputFiles(await markedFile("png"));
				await expect(file).toHaveAccessibleDescription(/Sending to Siluet/);
				await expect(size).toHaveValue("1:1");
				await panel.getByRole("button", { name: "Review request" }).click();
				await expect(panel).toContainText("Waiting for aspect ratio");
				await expect(panel).not.toContainText("Requested size 1:1.");
				await panel.getByRole("button", { name: "Review when ready" }).click();
			} finally {
				stage.resolve();
			}
			await expect(panel).toContainText("Requested size 4:3. Billing tier 2K.");
			await expect(uploadConsent(page)).not.toBeChecked();
			await expect(panel.getByRole("button", { name: "Queue 1 request" })).toBeDisabled();
			expect(fixtures.uploads).toHaveLength(0);
			expect(fixtures.submissions).toHaveLength(0);
		},
		undefined,
		models,
		{ provider: { taskModel: successor } },
	);
});
