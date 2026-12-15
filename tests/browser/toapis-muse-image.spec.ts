import { readFile } from "node:fs/promises";
import { expect } from "@playwright/test";
import { d4Disclosure } from "../../src/lib/shared/media-catalog/filtering";
import { markedFile } from "../fixtures/local-image";
import { providerFixtureKeys } from "../fixtures/provider-connections";
import {
	editedImagePath,
	editedPng,
	referenceHost,
	secondSignedReference,
	signedReference,
} from "../fixtures/reference-edit";
import { chooseUrl, prompt, uploadConsent, withEditStudio } from "./edit-studio-fixture";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

const model = "muse-image";
const otherHost = "sky.example.org";
const sky = secondSignedReference.replace(referenceHost, otherHost);

for (const operation of ["text-to-image", "reference-image-edit"]) {
	test(`Muse Image ${operation} saves one unpriced request and downloads the original offline`, async ({
		page,
	}) => {
		test.setTimeout(60_000);
		await withEditStudio(
			page,
			"toapis",
			"completed",
			async ({ origin, fixtures, restart, assertPrivate, assertRedacted }) => {
				const edit = operation === "reference-image-edit";
				const before = fixtures.requests.length;
				await page.goto(`${origin}/image`);
				await page.getByLabel("Model", { exact: true }).selectOption(`toapis:${model}`);
				await page.getByLabel("Operation", { exact: true }).selectOption(operation);
				await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
				const size = page.getByLabel("Size", { exact: true });
				await expect(size).toHaveValue("1:1");
				if (edit) await size.selectOption("4:5");
				const review = page.getByRole("region", { name: "Review request" });
				const inspect = review.getByRole("button", { name: "Review request" });
				const queue = review.getByRole("button", { name: "Queue 1 request" });
				const consent = review.getByLabel("I accept the unknown cost of this request.");
				async function acceptReview() {
					const reviewing = page.waitForResponse("**/image/review");
					await inspect.click();
					const response = await reviewing;
					expect(response.ok()).toBe(true);
					assertRedacted(await response.text());
					const input = response.request().postDataJSON();
					const reply = await response.json();
					expect(reply).toMatchObject({
						token: expect.any(String),
						quote: { status: "unknown", reason: "rate-unavailable" },
						access: { state: "listed" },
						batch: {
							position: 1,
							terms: { revision: input.batch.revision, requiresUploadConsent: false, slots: [] },
						},
					});
					await expect(consent).not.toBeChecked();
					await expect(queue).toBeDisabled();
					await consent.check();
					await expect(queue).toBeEnabled();
					return {
						...input,
						batch: { ...input.batch, terms: reply.batch.terms, acceptUploadCost: false },
						token: reply.token,
						acceptUnknown: true,
					};
				}

				if (edit) {
					await chooseUrl(page, 1, signedReference);
					await chooseUrl(page, 2, sky);
					await chooseUrl(page, 3, signedReference);
					await expect(review).toContainText("Reference images 1 and 3 use the same URL.");
					await expect(inspect).toHaveCount(0);
					await expect(queue).toBeDisabled();
					await page.getByRole("button", { name: "Remove reference image 3" }).click();
					await acceptReview();
					await page.getByRole("button", { name: "Move up reference image 2" }).click();
					await expect(queue).toBeDisabled();
				} else await expect(page.getByText("Use a URL", { exact: true })).toHaveCount(0);

				const accepted = await acceptReview();
				await expect(review).toContainText(d4Disclosure("toapis"));
				await expect(review).toContainText("A lost reply can leave a charge");
				await expect(review).toContainText("chooses the pixel dimensions automatically");
				await expect(review).toContainText("Gallery saves images up to 20 megapixels");
				if (edit) {
					await expect(review).toContainText("ToAPIs does not say whether order matters");
					await expect(review.locator("ol li")).toHaveText([
						`1. Reference B · ${otherHost} (URL reference)`,
						`2. Reference A · ${referenceHost} (URL reference)`,
					]);
				}
				const fields = { model, size: edit ? "4:5" : "1:1", n: 1, disable_nsfw: false };
				await review.getByRole("tab", { name: "Outgoing request" }).click();
				await expect(review).toContainText("POST https://api.toapis.com/v1/images/generations");
				expect(JSON.parse((await review.locator("pre code").textContent()) ?? "")).toEqual({
					...fields,
					prompt: prompt.replace(/<.*>/, "<[URL hidden]>"),
					...(edit && { image_urls: ["[remote URL hidden]", "[remote URL hidden]"] }),
				});
				await review.getByRole("tab", { name: "Review", exact: true }).click();
				expect(fixtures.requests).toHaveLength(before);
				const queuing = page.waitForResponse("**/image/queue");
				await queue.click();
				const queued = await queuing;
				expect(queued.ok()).toBe(true);
				expect(queued.request().postDataJSON()).toEqual(accepted);
				const { jobId } = await queued.json();
				await viewQueuedJob(page, jobId);
				const gallery = `/gallery/${jobId}`;
				await expect(page.getByRole("link", { name: "Open saved image" })).toHaveAttribute(
					"href",
					gallery,
					{ timeout: 20_000 },
				);
				expect(fixtures.submissions).toEqual([
					{ ...fields, prompt, ...(edit && { image_urls: [sky, signedReference] }) },
				]);
				const key = providerFixtureKeys.toapis;
				expect(fixtures.requests.slice(before)).toEqual([
					{ path: "/toapis/submit", method: "POST", key },
					{ path: fixtures.statusPaths[0], method: "GET", key },
					{ path: editedImagePath, method: "GET", key: null },
				]);
				await assertPrivate();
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
			{ privateMarkers: [otherHost], provider: { taskModel: model } },
		);
	});
}

for (const refuseUpload of [false, true]) {
	test(`Muse Image mixed edit ${refuseUpload ? "stops on upload refusal" : "keeps slot order and saves offline"}`, async ({
		page,
	}) => {
		test.setTimeout(60_000);
		await withEditStudio(
			page,
			"toapis",
			"completed",
			async ({ origin, fixtures, restart, assertPrivate }) => {
				await page.goto(`${origin}/image`);
				await page.getByLabel("Model", { exact: true }).selectOption(`toapis:${model}`);
				await page.getByLabel("Operation", { exact: true }).selectOption("reference-image-edit");
				await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
				const file = (slot: number) => page.getByLabel(`Reference image ${slot}`, { exact: true });
				await file(1).setInputFiles(await markedFile("png"));
				await expect(file(1)).toHaveAccessibleDescription(/Cleaned copy ready\./);
				await expect(page.getByLabel("Size", { exact: true })).toHaveValue("4:3");
				await chooseUrl(page, 2, signedReference);
				if (!refuseUpload) {
					await file(3).setInputFiles(await markedFile("jpeg", 1));
					await expect(file(3)).toHaveAccessibleDescription(/Cleaned copy ready\./);
				}

				const review = page.getByRole("region", { name: "Review request" });
				await review.getByRole("button", { name: "Review request" }).click();
				await expect(review).toContainText("no file limits specific to Muse");
				const queue = review.getByRole("button", { name: "Queue 1 request" });
				const consent = review.getByLabel("I accept the unknown cost of this request.");
				await expect(uploadConsent(page)).not.toBeChecked();
				await expect(consent).not.toBeChecked();
				await consent.check();
				await expect(queue).toBeDisabled();
				await uploadConsent(page).check();
				if (!refuseUpload)
					await page.route(
						"**/image/file-queue",
						async (route) => {
							// Replay the reviewed file draft with altered terms before allowing the real claim.
							const claim = route.request().postDataJSON();
							for (const change of [
								{ acceptUnknown: false },
								{ batch: { ...claim.batch, acceptUploadCost: false } },
								{ draft: { ...claim.draft, prompt: "Changed after Review" } },
							]) {
								const refused = await route.fetch({
									postData: JSON.stringify({ ...claim, ...change }),
								});
								expect([400, 409]).toContain(refused.status());
							}
							expect(fixtures.uploads).toHaveLength(0);
							expect(fixtures.submissions).toHaveLength(0);
							await route.continue();
						},
						{ times: 1 },
					);
				expect(fixtures.uploads).toHaveLength(0);
				await queue.click();
				await viewQueuedJob(page);
				const job = page.getByRole("article");
				if (refuseUpload) {
					await expect(job).toContainText("rejected", { timeout: 15_000 });
					expect(fixtures.uploads).toHaveLength(1);
					expect(fixtures.submissions).toHaveLength(0);
					await assertPrivate();
					return;
				}

				const open = job.getByRole("link", { name: "Open saved image" });
				await expect(open).toBeVisible({ timeout: 20_000 });
				const gallery = await open.getAttribute("href");
				expect(fixtures.uploads.map(({ file }) => file.type)).toEqual(["image/png", "image/jpeg"]);
				expect(fixtures.submissions).toEqual([
					{
						model,
						prompt,
						size: "4:3",
						n: 1,
						disable_nsfw: false,
						image_urls: [fixtures.hostedFor(1), signedReference, fixtures.hostedFor(2)],
					},
				]);
				await assertPrivate();
				await fixtures.stop();
				await restart();
				await page.goto(origin + gallery);
				const downloading = page.waitForEvent("download");
				await page.getByRole("link", { name: "Download image", exact: true }).click();
				expect(await readFile(await (await downloading).path())).toEqual(editedPng);
				await assertPrivate();
			},
			undefined,
			[model],
			{
				provider: {
					taskModel: model,
					uploadResponse: refuseUpload
						? () => Response.json({ success: false }, { status: 400 })
						: undefined,
				},
			},
		);
	});
}
