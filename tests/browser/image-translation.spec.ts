import { readFile } from "node:fs/promises";
import { expect } from "@playwright/test";
import { d4Acknowledgement } from "../../src/lib/shared/media-catalog/filtering";
import { markedFile } from "../fixtures/local-image";
import { editedPng, signedReference } from "../fixtures/reference-edit";
import { chooseUrl, uploadConsent, withEditStudio } from "./edit-studio-fixture";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

const model = "poyo-ai/image-translator";
for (const local of [false, true]) {
	test(
		local
			? "Translate one local PNG and reopen the saved image offline"
			: "Translate one public URL without sending the prior prompt",
		async ({ page }) => {
			test.setTimeout(60_000);
			await withEditStudio(
				page,
				"poyo",
				"completed",
				async ({ origin, fixtures, restart, assertPrivate, post }) => {
					await page.goto(`${origin}/image`);
					const picker = page.getByLabel("Model", { exact: true });
					if (!local) {
						const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
						await prompt.fill("A poster in a shop window");
						await picker.selectOption(`poyo:${model}`);
						await picker.selectOption("seedream-5.5");
						await expect(prompt).toHaveValue("A poster in a shop window");
					}
					await picker.selectOption(`poyo:${model}`);
					await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveCount(0);
					const source = page.getByLabel("Source language", { exact: true });
					const target = page.getByLabel("Target language", { exact: true });
					await expect(source).toHaveValue("auto");
					await expect(target).toHaveValue("");
					const review = page.getByRole("region", { name: "Review request", exact: true });
					const inspect = review.getByRole("button", { name: "Review request", exact: true });
					const queue = review.getByRole("button", { name: "Queue 1 request" });
					if (local) {
						const file = page.getByLabel("Reference image 1", { exact: true });
						await file.setInputFiles(await markedFile("png"));
						await expect(file).toHaveAccessibleDescription(/Cleaned copy ready/);
					} else {
						await chooseUrl(page, 1, signedReference);
						await source.selectOption("fr");
					}
					await expect(inspect).toBeDisabled();
					await expect(queue).toBeDisabled();
					await target.selectOption("ja");
					const reviewing = page.waitForResponse(
						local ? "**/image/file-review" : "**/image/review",
					);
					await inspect.click();
					const response = await reviewing;
					expect(response.ok()).toBe(true);
					const reply = await response.json();
					expect(reply.quote).toMatchObject({ status: "unknown", reason: "rate-unavailable" });
					if (local) {
						expect(reply.batch.terms).toMatchObject({
							requiresUploadConsent: false,
							slots: [{ position: 1, copy: 1, transfer: "first" }],
						});
						const body = response.request().postDataJSON();
						const click = {
							...body,
							batch: { ...body.batch, terms: reply.batch.terms, acceptUploadCost: false },
							token: reply.token,
							acceptUnknown: true,
						};
						const approved = { ...click, acknowledgeD4: true };
						for (const invalid of [
							click,
							{ ...approved, acceptUnknown: false },
							{
								...approved,
								draft: { ...body.draft, options: { ...body.draft.options, target_language: "de" } },
							},
						]) {
							expect((await post("/image/file-queue", invalid)).status()).toBe(400);
						}
					}
					await expect(review.getByText("Translate image", { exact: true })).toBeVisible();
					await expect(review).toContainText("Seedream 5.5 on Poyo.ai");
					await expect(review).toContainText("not tested individually");
					await expect(review).toContainText("20 megapixels");
					await expect(review).toContainText("16,384 pixels per edge");
					await expect(review).toContainText("up to 50 MB");
					await expect(review).toContainText(
						`Source language: ${local ? "Detect automatically" : "French"}. Target language: Japanese.`,
					);
					await expect(uploadConsent(page)).toHaveCount(0);
					await expect(queue).toBeDisabled();
					await review.getByLabel(d4Acknowledgement("api"), { exact: true }).check();
					await expect(queue).toBeDisabled();
					await review.getByLabel("I accept the unknown cost of this request.").check();
					expect(fixtures.uploads).toHaveLength(0);
					expect(fixtures.submissions).toHaveLength(0);
					await queue.click();
					await viewQueuedJob(page);
					const link = page.getByRole("link", { name: "Open saved image" });
					if (local) await expect(link).toBeVisible({ timeout: 30000 });
					else await expect.poll(() => fixtures.submissions.length).toBe(1);
					expect(fixtures.uploads).toHaveLength(local ? 1 : 0);
					expect(fixtures.submissions).toEqual([
						{
							model,
							input: {
								image_urls: [local ? fixtures.hostedFor(1) : signedReference],
								target_language: "ja",
								...(!local && { source_language: "fr" }),
							},
						},
					]);
					await assertPrivate();
					if (!local) return;
					const gallery = await link.getAttribute("href");
					await fixtures.stop();
					await restart();
					await page.goto(origin + gallery);
					await expect(page.getByText("PNG · ")).toBeVisible();
					const downloading = page.waitForEvent("download");
					await page.getByRole("link", { name: "Download image", exact: true }).click();
					expect(await readFile(await (await downloading).path())).toEqual(editedPng);
					await assertPrivate();
				},
				undefined,
				[model],
				{ provider: { taskModel: model } },
			);
		},
	);
}
