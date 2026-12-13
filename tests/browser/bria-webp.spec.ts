import { createHash } from "node:crypto";
import { expect } from "@playwright/test";
import { d4Acknowledgement } from "../../src/lib/shared/media-catalog/filtering";
import { localWebp } from "../fixtures/local-webp";
import { editedPng } from "../fixtures/reference-edit";
import { withEditStudio } from "./edit-studio-fixture";
import { ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

for (const scenario of ["cleaned", "original", "download retry"] as const) {
	const clean = scenario !== "original";
	const missing = scenario === "download retry";
	test(`Bria uploads the exact reviewed WebP once (${scenario}) and reopens its PNG offline`, async ({
		page,
	}) => {
		test.setTimeout(120_000);
		page.setDefaultTimeout(15_000);
		await withEditStudio(
			page,
			"poyo",
			missing ? "link-missing-once" : "completed",
			async ({ origin, fixtures, restart, assertPrivate }) => {
				if (!clean) {
					const { revision } = await (
						await ownerRequest(page).get(`${origin}/settings/privacy/state`)
					).json();
					const setting = await ownerRequest(page).post(`${origin}/settings/privacy?/cleaning`, {
						headers: { origin, accept: "text/html" },
						form: { expectedRevision: String(revision) },
					});
					expect(setting.ok()).toBe(true);
				}
				await page.goto(`${origin}/image`);
				await page.getByLabel("Model", { exact: true }).selectOption("poyo:bria-rmbg-3.0");
				const image = await localWebp(clean);
				const file = page.getByLabel("Reference image 1", { exact: true });
				await file.setInputFiles({
					name: image.name,
					mimeType: image.mimeType,
					buffer: image.buffer,
				});
				await expect(file).toHaveAccessibleDescription(
					clean ? /Cleaned copy ready/ : /File checked · Not cleaned/,
				);
				const review = page.getByRole("region", { name: "Review request", exact: true });
				const signed = page.waitForResponse(
					(response) =>
						response.url() === `${origin}/image/file-review` &&
						response.request().method() === "POST",
				);
				await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
				const response = await signed;
				expect(response.ok()).toBe(true);
				const { files } = await response.json();
				const staged = files[0].stage;
				expect(staged).toMatchObject({
					mime: "image/webp",
					transform: clean ? "none" : "original",
				});
				const expected = clean ? image.cleaned : image.buffer;
				expect(staged.digest).toBe(createHash("sha256").update(expected).digest("hex"));
				expect(fixtures.uploads).toHaveLength(0);
				expect(fixtures.submissions).toHaveLength(0);
				const queue = review.getByRole("button", { name: "Queue 1 request" });
				await expect(queue).toBeDisabled();
				const d4 = review.getByLabel(d4Acknowledgement("both"), { exact: true });
				await d4.check();
				const consent = review.getByRole("checkbox", {
					name: "I accept the unknown cost of this request.",
				});
				if (await consent.count()) {
					await expect(queue).toBeDisabled();
					await consent.check();
				}
				await queue.press("Enter");
				await viewQueuedJob(page);
				if (missing) {
					const retry = page.getByRole("button", { name: "Retry download" });
					await expect(retry).toBeVisible({ timeout: 30_000 });
					await retry.press("Enter");
				}
				const link = page.getByRole("link", { name: "Open saved image" });
				await expect(link).toBeVisible({ timeout: 30_000 });
				const gallery = await link.getAttribute("href");
				expect(fixtures.uploads).toHaveLength(1);
				const [upload] = fixtures.uploads;
				expect(upload.parts).toEqual(["file"]);
				expect(upload.file).toMatchObject({ name: "reference.webp", type: "image/webp" });
				expect(Buffer.from(await upload.file.arrayBuffer())).toEqual(expected);
				expect(fixtures.submissions).toEqual([
					{ model: "bria-rmbg-3.0", input: { image_urls: [fixtures.hostedFor(1)] } },
				]);
				await assertPrivate();
				await restart();
				const remove = await ownerRequest(page).post(`${origin}/settings/providers/poyo?/remove`, {
					headers: { origin, accept: "text/html" },
					form: { provider: "poyo" },
				});
				expect(remove.ok()).toBe(true);
				const requests = fixtures.requests.length;
				await page.goto(origin + gallery);
				await expect(page.getByText("PNG · ")).toBeVisible();
				const downloaded = await ownerRequest(page).get(`${origin}${gallery}/media`);
				expect(downloaded.headers()["content-type"]).toBe("image/png");
				expect(await downloaded.body()).toEqual(editedPng);
				expect(fixtures.requests).toHaveLength(requests);
			},
		);
	});
}
