import { expect, type Page } from "@playwright/test";
import { d4Disclosure } from "../../src/lib/shared/media-catalog/filtering";
import { localFilenameMarker, localImageMarker, markedFile } from "../fixtures/local-image";
import { signedReference } from "../fixtures/reference-edit";
import { prompt, withEditStudio } from "./edit-studio-fixture";
import { ownerRequest } from "./owner-session";
import { test } from "./studio-test";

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

test("wan-2.7-image edits with a URL and a local PNG in order: one upload, one POST, a verified Save and an offline reopen", async ({
	page,
}) => {
	test.setTimeout(120_000);
	page.setDefaultTimeout(15_000);
	await withEditStudio(
		page,
		"poyo",
		"completed",
		async ({ origin, fixtures, restart, assertPrivate }) => {
			await page.goto(`${origin}/image`);
			await page.getByLabel("Model", { exact: true }).selectOption("poyo:wan-2.7-image");
			await page.getByLabel("Operation", { exact: true }).selectOption("reference-image-edit");
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
			const review = page.getByRole("region", { name: "Review request", exact: true });
			// The row's own range and its order quote, before any Review request.
			await expect(page.getByText("This model takes 1–4 references.").first()).toBeVisible();
			await expect(review.getByText("Poyo.ai uses the references in this order.")).toBeVisible();
			await chooseUrl(page, 1, signedReference);
			const file = page.getByLabel("Reference image 2", { exact: true });
			const attached = await markedFile("png");
			await file.setInputFiles(attached);
			await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./);
			await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
			const disclosure = review.getByRole("list", { name: "Provider disclosure" });
			await expect(disclosure).toContainText(d4Disclosure("poyo"));
			await expect(disclosure).toContainText("then submits one potentially billable edit");
			await expect(disclosure).not.toContainText(/upload price|retention/i);
			await expect(review.getByText("The estimate below covers the edit.")).toHaveCount(0);
			const queue = review.getByRole("button", { name: "Queue 1 request" });
			await expect(queue).toBeDisabled();
			// The missing model rate requires consent to the edit price.
			await review
				.getByRole("checkbox", { name: "I accept the unknown cost of this request." })
				.check();
			await queue.press("Enter");
			await expect(page).toHaveURL(/\/jobs/);
			const open = page.getByRole("article").getByRole("link", { name: "Open saved image" });
			await expect(open).toBeVisible({ timeout: 30_000 });
			// One upload for slot 2, and one POST with the URL first and the hosted upload second.
			expect(fixtures.uploads).toHaveLength(1);
			// D7: the cleaned copy goes out under a neutral name, without the local image's metadata.
			const [upload] = fixtures.uploads;
			expect(upload.parts).toEqual(["file"]);
			expect(upload.file.name).toBe("reference.png");
			expect(upload.file.type).toBe(attached.mimeType);
			const sent = Buffer.from(await upload.file.arrayBuffer());
			expect(sent.includes(Buffer.from(localImageMarker))).toBe(false);
			expect(sent.includes(Buffer.from(localFilenameMarker))).toBe(false);
			expect(fixtures.submissions).toHaveLength(1);
			expect(fixtures.submissions[0]).toMatchObject({
				model: "wan-2.7-image",
				input: {
					image_urls: [signedReference, fixtures.hostedFor(1)],
					n: 1,
					enable_safety_checker: false,
				},
			});
			const gallery = (await open.getAttribute("href")) ?? "";
			await assertPrivate();
			// After a restart with the key removed, the saved original reopens from Gallery unchanged.
			await restart();
			const removed = await ownerRequest(page).post(`${origin}/settings/providers/poyo?/remove`, {
				headers: { origin, accept: "text/html" },
				form: { provider: "poyo" },
			});
			expect(removed.ok()).toBe(true);
			const calls = fixtures.requests.length;
			await page.goto(origin + gallery);
			await expect(page.getByText("PNG · ")).toBeVisible();
			const media = await ownerRequest(page).get(`${origin}${gallery}/media`);
			expect(media.headers()["content-type"]).toBe("image/png");
			expect(fixtures.requests.length).toBe(calls);
			expect(fixtures.submissions).toHaveLength(1);
			await assertPrivate();
		},
	);
});
