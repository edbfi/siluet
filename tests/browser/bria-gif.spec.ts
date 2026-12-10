import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import sharp from "sharp";
import type { StageDescriptor } from "../../src/lib/shared/image-studio/file-edit";
import { briaWebpKey } from "../../src/lib/shared/image-studio/local-webp";
import { d4Acknowledgement } from "../../src/lib/shared/media-catalog/filtering";
import { briaGif, gifComment, gifFilename, gifForReview, gifMarker } from "../fixtures/bria-gif";
import { withEditStudio } from "./edit-studio-fixture";
import { ownerRequest } from "./owner-session";
import { test } from "./studio-test";

const buildRoot = process.env.SILUET_BRIA_GIF_FIXTURE_BUILD;
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
async function stage(page: Page, origin: string, buffer: Buffer) {
	return ownerRequest(page).post(`${origin}/image/files/${crypto.randomUUID()}`, {
		headers: { origin, "content-type": "application/octet-stream" },
		data: buffer,
	});
}

test("Bria GIF held build refuses direct staging and Review", async ({ page }) => {
	await withEditStudio(page, "poyo", "completed", async ({ origin, fixtures, post }) => {
		await page.goto(`${origin}/image`);
		await page.getByLabel("Model", { exact: true }).selectOption("poyo:bria-rmbg-3.0");
		const slot = page.getByLabel("Reference image 1", { exact: true });
		await expect(slot).not.toHaveAttribute("accept", /gif/i);
		const { original } = gifForReview();
		const response = await stage(page, origin, original);
		expect(response.status()).toBe(422);
		expect(await response.json()).toMatchObject({ code: "format" });
		const forged = {
			draft: crypto.randomUUID(),
			handle: crypto.randomUUID(),
			deadline: Date.now() + 60_000,
			mime: "image/gif",
			size: original.length,
			digest: sha(original),
			transform: "none",
		};
		const refused = await post("/image/file-review", {
			operationKey: briaWebpKey,
			draft: {
				model: briaWebpKey.model,
				operation: briaWebpKey.operation,
				prompt: "",
				options: {},
				references: [{ kind: "file", stage: forged }],
			},
			count: 1,
			retryLimit: 0,
			acceptUnknown: false,
		});
		expect(refused.status()).toBe(400);
		expect([fixtures.uploads.length, fixtures.submissions.length]).toEqual([0, 0]);
	});
});

for (const clean of [true, false]) {
	test(`Bria GIF fixture sends the reviewed ${clean ? "cleaned" : "original"} bytes on retry and saves its PNG`, async ({
		page,
	}) => {
		test.skip(!buildRoot, "Requires the isolated built GIF qualification fixture.");
		test.setTimeout(120_000);
		page.setDefaultTimeout(15_000);
		const png = await sharp(Buffer.of(10, 20, 30, 255, 0, 0, 0, 0), {
			raw: { width: 2, height: 1, channels: 4 },
		})
			.png()
			.toBuffer();
		await withEditStudio(
			page,
			"poyo",
			clean ? "completed" : "link-missing-once",
			async ({ origin, fixtures, post, restart, assertPrivate }) => {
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
				const file = page.getByLabel("Reference image 1", { exact: true });
				await expect(file).toHaveAttribute("accept", /image\/gif/);
				for (const buffer of [
					briaGif({ global: false }),
					briaGif({ extensions: [gifComment(Buffer.from(gifMarker), 0xee)] }),
					briaGif({ extraImage: true }),
				]) {
					const response = await stage(page, origin, buffer);
					expect(response.status()).toBe(422);
					expect(await response.json()).toMatchObject({ code: "declined" });
				}
				const { original, cleaned } = gifForReview();
				await file.setInputFiles({ name: gifFilename, mimeType: "image/gif", buffer: original });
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
				const { token, files, requiresConsent } = await response.json();
				const reviewed = response.request().postDataJSON();
				const staged = files[0].stage;
				const expected = clean ? cleaned : original;
				expect(staged).toMatchObject({
					mime: "image/gif",
					transform: clean ? "none" : "original",
					digest: sha(expected),
					size: expected.length,
				});
				const preview = await ownerRequest(page).get(
					`${origin}/image/files/${staged.draft}/${staged.handle}`,
				);
				expect(preview.headers()["content-type"]).toBe("image/gif");
				expect(await preview.body()).toEqual(expected);
				await expect(
					review.getByText(
						`GIF · ${(expected.length / 1000).toFixed(1)} KB (${expected.length} bytes)`,
					),
				).toBeVisible();
				await expect(
					review.getByRole("img", { name: clean ? "Cleaned local copy" : "Attached file" }),
				).toBeVisible();
				if (clean)
					await expect(
						review.getByText(/Palette entries, including unused colors/).first(),
					).toBeVisible();

				const otherStage = await stage(page, origin, original);
				expect(otherStage.ok()).toBe(true);
				const { stage: removed } = await otherStage.json();
				const otherReview = {
					...reviewed,
					draft: { ...reviewed.draft, references: [{ kind: "file", stage: removed }] },
				};
				const signedOther = await post("/image/file-review", otherReview);
				expect(signedOther.ok()).toBe(true);
				const removedResponse = await ownerRequest(page).delete(
					`${origin}/image/files/${removed.draft}`,
					{
						headers: { origin },
					},
				);
				expect(removedResponse.status()).toBe(204);
				const otherTerms = (await signedOther.json()) as {
					token: string;
					files: { stage: StageDescriptor }[];
				};
				const stale = await post("/image/file-queue", {
					...otherReview,
					draft: {
						...otherReview.draft,
						references: [{ kind: "file", stage: otherTerms.files[0].stage }],
					},
					token: otherTerms.token,
					acknowledgeD4: true,
					acceptUnknown: true,
				});
				expect(stale.status()).toBe(409);

				const refused = await post("/image/file-queue", {
					...reviewed,
					token,
					acceptUnknown: true,
				});
				expect(refused.status()).toBe(400);
				const forged = { ...staged, digest: "0".repeat(64) };
				const rejected = await post("/image/file-queue", {
					...reviewed,
					token,
					acknowledgeD4: true,
					acceptUnknown: true,
					draft: { ...reviewed.draft, references: [{ kind: "file", stage: forged }] },
				});
				expect(rejected.status()).toBe(400);
				expect([fixtures.uploads.length, fixtures.submissions.length]).toEqual([0, 0]);

				const queue = review.getByRole("button", { name: "Queue 1 request" });
				await expect(queue).toBeDisabled();
				await review.getByLabel(d4Acknowledgement("both"), { exact: true }).check();
				if (requiresConsent) {
					await expect(queue).toBeDisabled();
					await review
						.getByRole("checkbox", { name: "I accept the unknown cost of this request." })
						.check();
				}
				const queued = page.waitForResponse(
					(response) => response.url() === `${origin}/image/file-queue` && response.ok(),
				);
				await queue.press("Enter");
				const admitted = await queued;
				await expect(page).toHaveURL(/\/jobs/);
				if (!clean) {
					const retry = page.getByRole("button", { name: "Retry download" });
					await expect(retry).toBeVisible({ timeout: 30_000 });
					await retry.press("Enter");
				}
				const link = page.getByRole("link", { name: "Open saved image" });
				await expect(link).toBeVisible({ timeout: 30_000 });
				const gallery = await link.getAttribute("href");
				expect(gallery).toMatch(/^\/gallery\//);
				expect(
					fixtures.requests
						.filter(({ path }) => path === "/poyo/upload")
						.map(({ method }) => method),
				).toEqual(["POST", "POST"]);
				expect(fixtures.uploads).toHaveLength(2);
				for (const upload of fixtures.uploads) {
					expect(upload.parts).toEqual(["file"]);
					expect(upload.file).toMatchObject({ name: "reference.gif", type: "image/gif" });
					expect(Buffer.from(await upload.file.arrayBuffer())).toEqual(expected);
				}
				expect(fixtures.submissions).toEqual([
					{ model: "bria-rmbg-3.0", input: { image_urls: [fixtures.hostedFor(2)] } },
				]);
				await assertPrivate();
				await restart();
				const remove = await ownerRequest(page).post(`${origin}/settings/providers/poyo?/remove`, {
					headers: { origin, accept: "text/html" },
					form: { provider: "poyo" },
				});
				expect(remove.ok()).toBe(true);
				const requests = fixtures.requests.length;
				const replay = await post("/image/file-queue", admitted.request().postDataJSON());
				expect(await replay.json()).toEqual(await admitted.json());
				await page.goto(origin + gallery);
				await expect(page.getByText("PNG · ")).toBeVisible();
				const [download] = await Promise.all([
					page.waitForEvent("download"),
					page.getByRole("link", { name: "Download image", exact: true }).press("Enter"),
				]);
				expect(await readFile(await download.path())).toEqual(png);
				expect(fixtures.requests).toHaveLength(requests);
			},
			undefined,
			undefined,
			{
				buildRoot,
				provider: { retryFirstUpload: true, resultPng: new Uint8Array(png) },
				privateMarkers: [gifFilename, gifMarker],
			},
		);
	});
}
