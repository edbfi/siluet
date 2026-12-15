import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { type APIResponse, expect, type Page, type Route } from "@playwright/test";
import sharp from "sharp";
import type { StageDescriptor } from "../../src/lib/shared/image-studio/file-edit";
import { briaWebpKey, qwenWebpKey } from "../../src/lib/shared/image-studio/local-webp";
import { d4Acknowledgement } from "../../src/lib/shared/media-catalog/filtering";
import { maxLocalGifBytes } from "../../src/lib/shared/media-staging/limits";
import { briaGif, gifComment, gifFilename, gifForReview, gifMarker } from "../fixtures/bria-gif";
import { providerFixtureKeys, type startProviderFixtures } from "../fixtures/provider-connections";
import { editedImagePath } from "../fixtures/reference-edit";
import { type Outcome, withEditStudio } from "./edit-studio-fixture";
import { ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

const gifEvidence = "verified on Poyo.ai for local GIF using recording-provider fixtures";
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
type ProviderRequests = ReturnType<typeof startProviderFixtures>["requests"];
type GifReview = {
	token: string;
	batch: { terms: unknown };
	files: { stage: StageDescriptor }[];
};
const providerPosts = (requests: ProviderRequests) =>
	requests.filter(({ method, path }) => method === "POST" && !path.startsWith("/dns/"));
async function stage(page: Page, origin: string, buffer: Buffer) {
	return ownerRequest(page).post(`${origin}/image/files/${crypto.randomUUID()}`, {
		headers: { origin, "content-type": "application/octet-stream" },
		data: buffer,
	});
}

test("Bria GIF admits one bounded reference and refuses neighboring keys at Review and Queue", async ({
	page,
}) => {
	await withEditStudio(page, "poyo", "completed", async ({ origin, fixtures, post }) => {
		await page.goto(`${origin}/image`);
		const model = page.getByLabel("Model", { exact: true });
		const slot = page.getByLabel("Reference image 1", { exact: true });
		await model.selectOption("poyo:bria-rmbg-3.0");
		await expect(slot).toHaveAttribute("accept", /image\/gif/);
		await model.selectOption("poyo:seedream-5.0-pro-edit");
		await expect(slot).toBeVisible();
		await expect(slot).not.toHaveAttribute("accept", /gif/i);
		const { original, cleaned } = gifForReview();
		const oversized = Buffer.alloc(maxLocalGifBytes + 1);
		original.copy(oversized);
		const tooLarge = await stage(page, origin, oversized);
		expect(tooLarge.status()).toBe(422);
		expect(await tooLarge.json()).toMatchObject({
			code: "declined",
			error: expect.stringContaining("The GIF exceeds 10 MB."),
		});
		const response = await stage(page, origin, original);
		expect(response.ok()).toBe(true);
		const prepared: { stage: StageDescriptor; shape: { width: number; height: number } } =
			await response.json();
		expect(prepared.shape).toEqual({ width: 2, height: 1 });
		expect(prepared.stage).toMatchObject({
			mime: "image/gif",
			size: cleaned.length,
			digest: sha(cleaned),
			transform: "none",
		});
		const draft = {
			model: briaWebpKey.model,
			operation: briaWebpKey.operation,
			prompt: "",
			options: {},
			references: [{ kind: "file", stage: prepared.stage }],
		};
		const request = {
			batch: { composer: crypto.randomUUID(), revision: 0, attachments: [crypto.randomUUID()] },
			operationKey: briaWebpKey,
			draft,
			count: 1,
			retryLimit: 0,
			acceptUnknown: false,
		};
		const review = await post("/image/file-review", request);
		expect(review.ok()).toBe(true);
		const { token, batch } = (await review.json()) as GifReview;
		expect(token).toEqual(expect.any(String));
		expect(batch.terms).toMatchObject({
			requiresUploadConsent: false,
			slots: [{ position: 1, copy: 1, transfer: "first" }],
		});

		const link = { kind: "url", url: "https://files.example.org/other.png" };
		const refused = [
			{ ...request, draft: { ...draft, references: [...draft.references, link] } },
			{ ...request, draft: { ...draft, guides: [link] } },
			...[
				{ ...briaWebpKey, model: "seedream-5.0-pro-edit", operation: "reference-image-edit" },
				qwenWebpKey,
			].map((key) => ({
				...request,
				operationKey: key,
				draft: { ...draft, model: key.model, operation: key.operation },
			})),
		];
		for (const candidate of refused) {
			expect((await post("/image/file-review", candidate)).status()).toBe(400);
			expect(
				(
					await post("/image/file-queue", {
						...candidate,
						batch: { ...candidate.batch, terms: batch.terms, acceptUploadCost: false },
						token,
						acknowledgeD4: true,
						acceptUnknown: true,
					})
				).status(),
			).toBe(400);
		}
		expect(providerPosts(fixtures.requests)).toEqual([]);
	});
});

test("Bria GIF shows a pending and then declined attachment in the file slot", async ({ page }) => {
	await page.addInitScript(() => {
		const guard: ProxyHandler<typeof createImageBitmap | typeof URL.createObjectURL> = {
			apply(target, receiver, args) {
				if (args[0] instanceof Blob && args[0].type === "image/gif") {
					document.documentElement.setAttribute("data-raw-gif-preview", "");
					throw new Error("The composer tried to preview the attached GIF directly.");
				}
				return Reflect.apply(target, receiver, args);
			},
		};
		window.createImageBitmap = new Proxy<typeof createImageBitmap>(window.createImageBitmap, guard);
		URL.createObjectURL = new Proxy<typeof URL.createObjectURL>(URL.createObjectURL, guard);
	});
	await withEditStudio(page, "poyo", "completed", async ({ origin, fixtures }) => {
		const reply = Promise.withResolvers<void>();
		const prepared = Promise.withResolvers<void>();
		const endpoint = /^\/image\/files\/[0-9a-f-]+$/;
		await page.route(
			(url) => url.origin === origin && endpoint.test(url.pathname),
			async (route) => {
				if (route.request().method() !== "POST") return route.fallback();
				const response = await route.fetch();
				prepared.resolve();
				await reply.promise;
				await route.fulfill({ response });
			},
		);
		await page.goto(`${origin}/image`);
		await page.getByLabel("Model", { exact: true }).selectOption("poyo:bria-rmbg-3.0");
		const file = page.getByLabel("Reference image 1", { exact: true });
		const preview = page.getByRole("figure").filter({ hasText: gifFilename });
		const message = "GIF previews appear in Review after verification.";
		const review = page.getByRole("button", { name: "Review request", exact: true });
		const staged = page.waitForResponse(
			(response) =>
				response.request().method() === "POST" && endpoint.test(new URL(response.url()).pathname),
		);
		try {
			await file.setInputFiles({
				name: gifFilename,
				mimeType: "image/gif",
				buffer: briaGif({ extraImage: true }),
			});
			await prepared.promise;
			await expect(file).toHaveAccessibleDescription(/Sending to Siluet|Waiting for Siluet/);
			await expect.soft(preview).toContainText(message);
			await expect(page.locator("[data-studio-contract]")).toContainText(gifEvidence);
			await expect(review).toBeEnabled();
			await expect(preview.getByRole("img")).toHaveCount(0);
		} finally {
			reply.resolve();
		}
		const response = await staged;
		expect(response.status()).toBe(422);
		expect(await response.json()).toMatchObject({ code: "declined" });
		await expect(file).toHaveAccessibleDescription(
			/The GIF is not a supported complete single-frame image/,
		);
		await expect.soft(preview).toContainText(message);
		await expect(page.locator("[data-studio-contract]")).toContainText(gifEvidence);
		await expect(review).toHaveCount(0);
		await expect(preview.getByRole("img")).toHaveCount(0);
		await expect(page.locator("[data-raw-gif-preview]")).toHaveCount(0);
		expect([fixtures.uploads.length, fixtures.submissions.length]).toEqual([0, 0]);
	});
});

for (const state of ["disconnected", "expired"] as const) {
	test(`Bria GIF identifies the fixture qualification when Review is ${state}`, async ({
		page,
	}) => {
		await withEditStudio(page, "poyo", "completed", async ({ origin, fixtures }) => {
			if (state === "disconnected") {
				const removed = await ownerRequest(page).post(`${origin}/settings/providers/poyo?/remove`, {
					headers: { origin, accept: "text/html" },
					form: { provider: "poyo" },
				});
				expect(removed.ok()).toBe(true);
			} else {
				await page.clock.install();
			}
			await page.goto(`${origin}/image`);
			await page.getByLabel("Model", { exact: true }).selectOption("poyo:bria-rmbg-3.0");
			const file = page.getByLabel("Reference image 1", { exact: true });
			await file.setInputFiles({
				name: gifFilename,
				mimeType: "image/gif",
				buffer: gifForReview().original,
			});
			await expect(file).toHaveAccessibleDescription(/Cleaned copy ready/);
			const review = page.getByRole("region", { name: "Review request", exact: true });
			if (state === "expired") {
				const signed = page.waitForResponse(
					(response) =>
						response.url() === `${origin}/image/file-review` &&
						response.request().method() === "POST",
				);
				await review.getByRole("button", { name: "Review request", exact: true }).click();
				const response = await signed;
				expect(response.ok()).toBe(true);
				const { files } = await response.json();
				await expect(review.getByLabel(d4Acknowledgement("both"), { exact: true })).toBeVisible();
				// Trigger the Review's focus check without advancing unrelated timers.
				await page.clock.setSystemTime(files[0].stage.deadline + 1);
				await page.evaluate(() => window.dispatchEvent(new Event("focus")));
				await expect(review.getByText(/File Review expired/)).toBeVisible();
			}
			await expect(review.locator("[data-studio-contract]")).toContainText(gifEvidence);
			expect(providerPosts(fixtures.requests)).toEqual([]);
		});
	});
}

test("Run again adopts a Bria GIF only after preparation succeeds", async ({ page }) => {
	const ordinaryPrompt = "An ordinary Image draft kept beside Bria history";
	const freshName = "fresh-bria-reference.gif";
	const stagePath = /^\/image\/files\/[0-9a-f-]+$/;
	await withEditStudio(
		page,
		"poyo",
		"rejected",
		async ({ origin, fixtures, post, assertRedacted, assertPrivate }) => {
			const model = page.getByLabel("Model", { exact: true });
			const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
			const file = page.getByLabel("Reference image 1", { exact: true });
			const panel = page.getByRole("region", { name: "Review request", exact: true });
			const review = panel.getByRole("button", { name: "Review request", exact: true });
			const queue = panel.getByRole("button", { name: "Queue 1 request" });
			const remove = page.getByRole("button", { name: "Remove reference image 1", exact: true });
			const { original, cleaned } = gifForReview();
			const attach = (name: string, buffer = original) =>
				file.setInputFiles({ name, mimeType: "image/gif", buffer });
			const replyTo = (path: string) =>
				page.waitForResponse(
					(response) => response.url() === origin + path && response.request().method() === "POST",
				);
			async function reviewGif() {
				const signed = replyTo("/image/file-review");
				await review.press("Enter");
				const response = await signed;
				expect(response.status()).toBe(200);
				const terms = await response.json();
				expect(terms.files[0].stage).toMatchObject({
					mime: "image/gif",
					size: cleaned.length,
					digest: sha(cleaned),
				});
				await expect(queue).toBeDisabled();
				const d4 = panel.getByLabel(d4Acknowledgement("both"), { exact: true });
				await expect(d4).not.toBeChecked();
				await d4.check();
				if (terms.requiresConsent) {
					await expect(queue).toBeDisabled();
					await panel
						.getByLabel("I accept the unknown cost of this request.", { exact: true })
						.check();
				}
				return { terms, body: response.request().postDataJSON() };
			}
			async function queueGif() {
				const queued = replyTo("/image/file-queue");
				await queue.press("Enter");
				const response = await queued;
				expect(response.status()).toBe(200);
				const { jobId } = await response.json();
				await viewQueuedJob(page, jobId);
				return jobId as string;
			}

			await page.goto(`${origin}/image`);
			await model.selectOption("poyo:bria-rmbg-3.0");
			await attach(gifFilename);
			await expect(file).toHaveAccessibleDescription(/Cleaned copy ready/);
			await remove.click();
			await leaveAndReturnToImage();
			await expect(model).toHaveValue("poyo:bria-rmbg-3.0");
			await expect(file).toHaveValue("");
			await attach(gifFilename);
			await expect(file).toHaveAccessibleDescription(/Cleaned copy ready/);
			await reviewGif();
			const originalJob = await queueGif();
			const job = page.locator(`#job-${originalJob}`);
			const again = job.getByRole("link", { name: "Run again" });
			await expect(again).toBeVisible();
			expect(fixtures.submissions).toHaveLength(1);
			await page.getByRole("link", { name: "Image Studio", exact: true }).click();
			await model.selectOption("seedream-5.5");
			await prompt.fill(ordinaryPrompt);

			const writes: string[] = [];
			page.on("request", (request) => {
				const { pathname } = new URL(request.url());
				if (
					request.method() === "POST" &&
					(stagePath.test(pathname) || /^\/image\/file-(review|queue)$/.test(pathname))
				)
					writes.push(pathname);
			});
			async function restoreBria() {
				await page.getByRole("link", { name: "Jobs", exact: true }).click();
				writes.length = 0;
				await again.click();
				await expect(
					page.getByText("Attach the files or links again. Siluet doesn't keep them.", {
						exact: true,
					}),
				).toBeVisible();
				await expect(model).toHaveValue("poyo:bria-rmbg-3.0");
				await expect(file).toHaveValue("");
				await expect(page.getByText(gifFilename, { exact: true })).toHaveCount(0);
				await expect(review).toHaveCount(0);
				await expect(queue).toBeDisabled();
				expect(writes).toEqual([]);
			}
			async function leaveAndReturnToImage() {
				await page.getByRole("link", { name: "Gallery", exact: true }).click();
				await expect(page).toHaveURL(`${origin}/gallery`);
				await page.getByRole("link", { name: "Image Studio", exact: true }).click();
			}

			for (const action of ["remove", "replace", "navigate"] as const) {
				await restoreBria();
				const staged = Promise.withResolvers<APIResponse>();
				const release = Promise.withResolvers<void>();
				const settled = Promise.withResolvers<void>();
				const isStage = (url: URL) => url.origin === origin && stagePath.test(url.pathname);
				let holding = false;
				const holdPrep = async (route: Route) => {
					if (holding || route.request().method() !== "POST") return route.fallback();
					holding = true;
					try {
						const response = await route.fetch();
						staged.resolve(response);
						await release.promise;
						await route.fulfill({ response });
					} catch (error) {
						// The browser can cancel the request when the candidate leaves its slot.
						staged.reject(error);
					} finally {
						settled.resolve();
					}
				};
				await page.route(isStage, holdPrep);
				try {
					await attach(freshName);
					expect((await staged.promise).ok()).toBe(true);
					await expect(file).toHaveAccessibleDescription(/Sending to Siluet|Waiting for Siluet/);
					await expect(review).toBeEnabled();
					if (action === "remove") {
						await remove.click();
						await expect(file).toHaveValue("");
					} else if (action === "replace") {
						await attach("declined.gif", briaGif({ extraImage: true }));
						await expect(file).toHaveAccessibleDescription(
							/not a supported complete single-frame image/,
						);
					} else {
						await leaveAndReturnToImage();
					}
				} finally {
					release.resolve();
					await page.unroute(isStage, holdPrep);
				}
				await settled.promise;
				if (action !== "navigate") {
					await expect(review).toHaveCount(0);
					await expect(page.getByText(freshName, { exact: true })).toHaveCount(0);
					await leaveAndReturnToImage();
				}
				await expect(model).toHaveValue("seedream-5.5");
				await expect(prompt).toHaveValue(ordinaryPrompt);
			}

			await restoreBria();
			await attach(freshName, briaGif({ extraImage: true }));
			await expect(file).toHaveAccessibleDescription(/not a supported complete single-frame image/);
			await expect(review).toHaveCount(0);
			await remove.click();
			await expect(file).toHaveValue("");
			await leaveAndReturnToImage();
			await expect(prompt).toHaveValue(ordinaryPrompt);
			expect(fixtures.submissions).toHaveLength(1);

			await restoreBria();
			await attach(freshName);
			await expect(file).toHaveAccessibleDescription(/Cleaned copy ready/);
			await leaveAndReturnToImage();
			await expect(model).toHaveValue("poyo:bria-rmbg-3.0");
			await expect(page.getByText(freshName, { exact: true }).first()).toBeVisible();
			await expect(file).toHaveAccessibleDescription(/Cleaned copy ready/);
			await expect(queue).toBeDisabled();
			const { terms, body } = await reviewGif();
			expect(body.operationKey).toEqual(briaWebpKey);
			const wrongGate = await post("/image/file-queue", {
				...body,
				batch: { ...body.batch, terms: terms.batch.terms, acceptUploadCost: false },
				operationKey: { ...briaWebpKey, operation: "image-to-image" },
				token: terms.token,
				acknowledgeD4: true,
				acceptUnknown: true,
			});
			expect(wrongGate.status()).toBe(400);
			expect(fixtures.submissions).toHaveLength(1);
			const newJob = await queueGif();
			expect(newJob).not.toBe(originalJob);
			await expect(
				page.locator(`#job-${newJob}`).getByRole("link", { name: "Run again" }),
			).toBeVisible();
			expect(fixtures.submissions).toHaveLength(2);
			expect(fixtures.uploads).toHaveLength(2);
			expect(Buffer.from(await fixtures.uploads[1].file.arrayBuffer())).toEqual(cleaned);

			const diagnostics = await ownerRequest(page).get(
				`${origin}/settings/diagnostics/__data.json`,
			);
			expect(diagnostics.status()).toBe(200);
			assertRedacted(await diagnostics.text());
			await assertPrivate();

			await page.getByRole("link", { name: "Image Studio", exact: true }).click();
			await model.selectOption("seedream-5.5");
			await prompt.fill(ordinaryPrompt);
			await restoreBria();
			await attach(freshName);
			await expect(file).toHaveAccessibleDescription(/Cleaned copy ready/);
			await remove.click();
			await leaveAndReturnToImage();
			await expect(model).toHaveValue("poyo:bria-rmbg-3.0");
			await expect(file).toHaveValue("");
			await expect(page.getByText(freshName, { exact: true })).toHaveCount(0);
			expect(fixtures.submissions).toHaveLength(2);
		},
		undefined,
		undefined,
		{ privateMarkers: [gifFilename, gifMarker, freshName, ordinaryPrompt] },
	);
});

const scenarios = [
	{ name: "cleaned automatic Save", clean: true, outcome: "completed" },
	{ name: "original automatic Save", clean: false, outcome: "completed" },
	{ name: "original missing result link", clean: false, outcome: "link-missing-once" },
	{ name: "original failed media transfer", clean: false, outcome: "media-unavailable" },
	{ name: "original interrupted submission", clean: false, outcome: "crash-after-acceptance" },
] as const satisfies readonly { name: string; clean: boolean; outcome: Outcome }[];

for (const { name, clean, outcome } of scenarios) {
	const title = `Bria GIF uses the exact reviewed bytes for ${name}`;
	const failedTransfer = outcome === "media-unavailable";
	const tag = failedTransfer ? "@server-timing" : [];
	test(title, { tag }, async ({ page }) => {
		const missingLink = outcome === "link-missing-once";
		const interrupted = outcome === "crash-after-acceptance";
		// Use the production 30 s and 120 s Save backoffs.
		test.setTimeout(failedTransfer ? 240_000 : 120_000);
		page.setDefaultTimeout(15_000);
		const png = await sharp(Buffer.of(10, 20, 30, 255, 0, 0, 0, 0), {
			raw: { width: 2, height: 1, channels: 4 },
		})
			.png()
			.toBuffer();
		let requestsAtCrash: ProviderRequests | undefined;
		await withEditStudio(
			page,
			"poyo",
			outcome,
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
				const contract = review.locator("[data-studio-contract]");
				await expect(contract).toContainText(gifEvidence);
				const signed = page.waitForResponse(
					(response) =>
						response.url() === `${origin}/image/file-review` &&
						response.request().method() === "POST",
				);
				await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
				const response = await signed;
				expect(response.ok()).toBe(true);
				const { token, files, requiresConsent, batch } = await response.json();
				await expect(contract).toContainText(gifEvidence);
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
				const otherTerms = (await signedOther.json()) as GifReview;
				const stale = await post("/image/file-queue", {
					...otherReview,
					batch: { ...otherReview.batch, terms: otherTerms.batch.terms, acceptUploadCost: false },
					draft: {
						...otherReview.draft,
						references: [{ kind: "file", stage: otherTerms.files[0].stage }],
					},
					token: otherTerms.token,
					acknowledgeD4: true,
					acceptUnknown: true,
				});
				expect(stale.status()).toBe(409);

				const accepted = { ...reviewed.batch, terms: batch.terms, acceptUploadCost: false };
				const refused = await post("/image/file-queue", {
					...reviewed,
					batch: accepted,
					token,
					acceptUnknown: true,
				});
				expect(refused.status()).toBe(400);
				const forged = { ...staged, digest: "0".repeat(64) };
				const rejected = await post("/image/file-queue", {
					...reviewed,
					batch: accepted,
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
				const claim = await admitted.json();
				expect(claim).toEqual({ jobId: expect.any(String) });
				const jobsUrl = `${origin}/jobs/${encodeURIComponent(claim.jobId)}`;
				const job = page.getByRole("article");
				const library = job.locator("[data-library]");
				const open = job.getByRole("link", { name: "Open saved image" });
				const retry = job.getByRole("button", { name: "Retry download" });
				const gallery = `/gallery/${encodeURIComponent(claim.jobId)}`;
				const mediaGet = { path: editedImagePath, method: "GET", key: null };
				const statusGet = {
					path: "/poyo/status/poyo-reference-edit-fixture-1",
					method: "GET",
					key: providerFixtureKeys.poyo,
				};
				const resultRequests = () =>
					fixtures.requests.filter(
						({ path }) => path.startsWith("/poyo/status/") || path === editedImagePath,
					);
				async function expectInterruptedJob() {
					// Discard the old Jobs document, which may have refreshed while the server was down.
					await page.goto("about:blank");
					expect((await page.goto(jobsUrl))?.status()).toBe(200);
					await expect(job).toHaveCount(1);
					await expect(job).toHaveAttribute("id", `job-${claim.jobId}`);
					await expect(
						job.getByText("May have been submitted", { exact: true }).first(),
					).toBeVisible();
					await expect(open).toHaveCount(0);
					await expect(retry).toHaveCount(0);
					expect(resultRequests()).toEqual([]);
				}
				if (interrupted) {
					await expect.poll(() => requestsAtCrash).toBeDefined();
				} else {
					await viewQueuedJob(page, claim.jobId);
					const failedGets = failedTransfer ? [mediaGet, mediaGet, mediaGet] : [];
					const failedStatuses = failedTransfer ? [503, 503, 503] : [];
					if (missingLink || failedTransfer) {
						await expect(library).toHaveText("Download failed", {
							timeout: failedTransfer ? 180_000 : 30_000,
						});
						await expect(open).toHaveCount(0);
						expect(resultRequests()).toEqual([statusGet, ...failedGets]);
						expect(fixtures.mediaStatuses).toEqual(failedStatuses);
						if (failedTransfer) fixtures.allowMedia();
						await retry.press("Enter");
					}
					await expect(library).toHaveText("Saved", { timeout: 30_000 });
					await expect(open).toHaveAttribute("href", gallery);
					const retryReads = missingLink || failedTransfer ? [statusGet] : [];
					expect(resultRequests()).toEqual([statusGet, ...failedGets, ...retryReads, mediaGet]);
					expect(fixtures.mediaStatuses).toEqual([...failedStatuses, 200]);
					await assertPrivate();
				}

				const requestsBeforeRestart = requestsAtCrash ?? [...fixtures.requests];
				const posts = providerPosts(requestsBeforeRestart);
				const uploadPost = { path: "/poyo/upload", method: "POST", key: providerFixtureKeys.poyo };
				expect(posts).toEqual([
					uploadPost,
					uploadPost,
					{ path: "/poyo/submit", method: "POST", key: providerFixtureKeys.poyo },
				]);
				expect(fixtures.uploads).toHaveLength(2);
				for (const upload of fixtures.uploads) {
					expect(upload.parts).toEqual(["file"]);
					expect(upload.file).toMatchObject({
						name: "reference.gif",
						type: "image/gif",
						size: expected.length,
					});
					expect(Buffer.from(await upload.file.arrayBuffer())).toEqual(expected);
				}
				expect(fixtures.submissions).toEqual([
					{ model: "bria-rmbg-3.0", input: { image_urls: [fixtures.hostedFor(2)] } },
				]);
				await restart();
				if (interrupted) await expectInterruptedJob();
				expect(providerPosts(fixtures.requests)).toEqual(posts);
				await page.goto(`${origin}/settings/providers/poyo`);
				await page.getByRole("button", { name: "Remove key", exact: true }).press("Enter");
				await expect(page.getByRole("status")).toHaveText("Key removed.");
				await expect(page.getByText("No key is saved.", { exact: true })).toBeVisible();
				const replay = await post("/image/file-queue", admitted.request().postDataJSON());
				expect(replay.ok()).toBe(true);
				expect(await replay.json()).toEqual(claim);
				if (interrupted) {
					await expectInterruptedJob();
					await assertPrivate();
				} else {
					await page.goto(origin + gallery);
					await expect(page.getByText("PNG · ")).toBeVisible();
					const [download] = await Promise.all([
						page.waitForEvent("download"),
						page.getByRole("link", { name: "Download image", exact: true }).press("Enter"),
					]);
					expect(await readFile(await download.path())).toEqual(png);
				}
				expect(providerPosts(fixtures.requests)).toEqual(posts);
				expect(fixtures.requests).toEqual(requestsBeforeRestart);
			},
			undefined,
			undefined,
			{
				provider: {
					retryFirstUpload: true,
					resultPng: new Uint8Array(png),
					beforeFirstSubmissionCrash: interrupted
						? (requests) => {
								requestsAtCrash = [...requests];
							}
						: undefined,
				},
				privateMarkers: [gifFilename, gifMarker],
			},
		);
	});
}
