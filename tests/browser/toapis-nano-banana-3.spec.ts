import { rm } from "node:fs/promises";
import { expect } from "@playwright/test";
import sharp from "sharp";
import pricing from "../../pricing/v1/toapis.json";
import {
	pricingCachePath,
	readLocalPricing,
} from "../../src/lib/server/services/pricing/local-feed";
import { d4Disclosure } from "../../src/lib/shared/media-catalog/filtering";
import { decodeToapisPricingFeed } from "../../src/lib/shared/pricing/toapis-feed";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { writeReviewPricing } from "../fixtures/review-pricing";
import { startStudio } from "./built-studio";
import { claimOwner, ownerRequest, signInOwner } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

const standard = "gemini-nano-banana-3";
const official = "gemini-nano-banana-3-official";
const reference = "https://images.example.com/orchard.webp";
const hosted = "https://storage.example.com/upload.png";
const prompt = "A leaf silhouette with a transparent background";
const instruction = "  Use https://example.com/nano-private\nfor the lighting.  ";
const feed = decodeToapisPricingFeed(pricing);
if (!feed) throw new Error("The bundled ToAPIs feed does not decode.");

test("Nano Banana 3 saves Standard text and edits, while Official offers only text", async ({
	page,
}) => {
	test.setTimeout(120_000);
	page.setDefaultTimeout(12_000);
	const directory = await createOwnerDirectory();
	const cacheHome = await createOwnerDirectory("siluet-nano-price-cache-");
	const { toapisExpiry } = await writeReviewPricing(cacheHome, 0, undefined, {}, feed);
	const expiredTime = toapisExpiry + 1_000;
	const cachePath = pricingCachePath(cacheHome, "toapis");
	const { cache } = await readLocalPricing(undefined, cachePath, "toapis");
	if (cache?.feed.provider !== "toapis") throw new Error("Missing cached ToAPIs fixture.");
	const { feed: originalFeed } = cache;
	const changedFeed = {
		...originalFeed,
		rows: originalFeed.rows.map((row) =>
			originalFeed.tables.model[row.model] === standard &&
			originalFeed.tables.tier[row.tier].resolution === "1K"
				? { ...row, usd: "0.03" }
				: row,
		),
	};
	const changeQuote = () => Bun.write(cachePath, JSON.stringify({ ...cache, feed: changedFeed }));
	const restoreQuote = () => Bun.write(cachePath, JSON.stringify(cache));
	const changedQuote = { status: "known", usd: { perRequest: "0.03" } };
	const png = await sharp({
		create: { width: 1024, height: 1024, channels: 4, background: "#738c4877" },
	})
		.png()
		.toBuffer();
	const submissions: { model: string }[] = [];
	const files: File[] = [];
	const object = "generation.task";
	const fixture = startProviderFixtures(async (request, path) => {
		if (path === "/toapis/models")
			return Response.json({
				success: true,
				object: "list",
				data: [standard, official].map((id) => ({ id })),
			});
		if (path === "/toapis/upload") {
			const file = (await request.formData()).get("file");
			if (!(file instanceof File)) return new Response(null, { status: 400 });
			files.push(file);
			return Response.json({
				success: true,
				data: { id: "fixture-upload", url: hosted, mime_type: file.type, size: file.size },
			});
		}
		if (path === "/toapis/submit") {
			const body = (await request.json()) as { model: string };
			submissions.push(body);
			return Response.json({
				id: `tsk_img_orchard_${submissions.length}`,
				object,
				model: body.model,
				status: "queued",
				progress: 0,
				created_at: Math.floor(Date.now() / 1000),
			});
		}
		const status = /^\/toapis\/status\/(tsk_img_orchard_(\d+))$/.exec(path);
		if (status) {
			const [, id, index] = status;
			const { model } = submissions[Number(index) - 1];
			return Response.json({
				id,
				object,
				model,
				status: "completed",
				progress: 100,
				expires_at: Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60,
				...(model === standard && {
					usage: { charge_type: "per_image", results: 1 },
					billing: { status: "settled", credits: "6", cost_usd: "0.03" },
				}),
				result: {
					type: "image",
					data: [{ url: "https://93.184.216.34/result/image", output_format: "png" }],
				},
			});
		}
		if (
			path === "/media/image" &&
			!request.headers.has("authorization") &&
			!request.headers.has("cookie")
		)
			return new Response(png, { headers: { "content-type": "image/png" } });
		return null;
	});
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	let stopped = false;
	const env = { ...fixture.env, XDG_CACHE_HOME: cacheHome };
	try {
		studio = await startStudio(directory, "0", false, env);
		const { origin, port } = studio.origin;
		await page.route(/^https?:/, (route) =>
			new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
		);
		await expect.poll(studio.token).not.toBe("");
		const password = crypto.randomUUID();
		await claimOwner(page, studio, password);
		const connected = await ownerRequest(page).post(
			`${origin}/settings/providers/toapis?/connect`,
			{
				headers: { origin, accept: "text/html" },
				form: { provider: "toapis", key: providerFixtureKeys.toapis },
			},
		);
		expect(connected.ok()).toBe(true);
		const galleries: string[] = [];
		for (const model of [standard, official]) {
			const operations =
				model === official ? ["text-to-image"] : ["text-to-image", "reference-image-edit"];
			for (const operation of operations) {
				const edit = operation === "reference-image-edit";
				const officialEdition = model === official;
				await page.goto(`${origin}/image`);
				await page.getByLabel("Model", { exact: true }).selectOption(`toapis:${model}`);
				const operationPicker = page.getByLabel("Operation", { exact: true });
				if (officialEdition) {
					await expect(
						page.getByText(
							"Edit with references · Review only. ToAPIs can return several images even for one reference. Gallery cannot save that delivery yet.",
						),
					).toBeVisible();
					await expect(operationPicker).toHaveCount(0);
					await expect(page.getByText("Use a URL", { exact: true })).toHaveCount(0);
				} else await operationPicker.selectOption(operation);
				await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
				const tier = page.getByLabel(officialEdition ? "Quality" : "Resolution", { exact: true });
				const size = page.getByLabel("Size", { exact: true });
				const defaultSize = officialEdition || edit ? "auto" : "1:1";
				await expect(size).toHaveValue(defaultSize);
				await expect(tier).toHaveValue("4K");
				await expect(tier.locator("option")).toHaveText(["1K", "2K", "4K"]);
				await tier.selectOption("1K");
				await page.getByLabel("Background", { exact: true }).selectOption("transparent");
				const personGeneration = page.getByLabel("Person generation (optional)", { exact: true });
				const system = page.getByRole("textbox", { name: "System instruction (optional)" });
				if (officialEdition) {
					await expect(system).toHaveAccessibleDescription(/Siluet accepts up to 5,000 characters/);
					await system.fill(instruction);
					await page.getByLabel("Grounding", { exact: true }).selectOption("web");
					await expect(personGeneration).toHaveValue("");
					await expect(personGeneration.locator("option")).toHaveText([
						"Model default",
						"ALLOW_ALL",
						"ALLOW_ADULT",
						"ALLOW_NONE",
					]);
				} else {
					await expect(personGeneration).toHaveCount(0);
					await expect(system).toHaveCount(0);
				}
				if (edit) {
					await page.getByText("Use a URL", { exact: true }).first().press("Enter");
					const url = page.getByRole("textbox", {
						name: "HTTP or HTTPS URL for reference image 1",
					});
					await url.fill(reference);
					await url.press("Enter");
					const file = page.getByLabel("Reference image 2", { exact: true });
					await file.setInputFiles({ name: "orchard.png", mimeType: "image/png", buffer: png });
					await expect(file).toHaveAccessibleDescription(/Cleaned copy ready/);
				}
				const before = fixture.requests.length;
				const review = page.getByRole("region", { name: "Review request" });
				if (officialEdition) {
					await review.getByRole("tab", { name: "Outgoing request" }).click();
					const preview = review.locator("pre code");
					await expect(preview).toContainText('"systemInstruction": "  Use [URL hidden]');
					await expect(preview).not.toContainText("nano-private");
					await review.getByRole("tab", { name: "Review", exact: true }).click();
				}
				const standardText = !officialEdition && !edit;
				const reviewResponse = standardText
					? page.waitForResponse((response) => new URL(response.url()).pathname === "/image/review")
					: undefined;
				await review.getByRole("button", { name: "Review request", exact: true }).click();
				await expect(
					review.getByText("PNG, as the provider documents for this model.", { exact: true }),
				).toBeVisible();
				await expect(review.getByText(d4Disclosure("toapis"), { exact: true })).toBeVisible();
				if (edit)
					await expect(
						review.getByText(/automatic aspect ratio matching at Auto size/),
					).toBeVisible();
				await expect(review.getByText(/8K is unavailable/)).toContainText(
					officialEdition ? "exceed Gallery's limits" : "does not document its output dimensions",
				);
				if (officialEdition) {
					await expect(
						review.getByText(/settles the charge based on actual token usage/),
					).toBeVisible();
					await expect(review.getByText(/Gallery saves one verified image/)).toContainText(
						"ToAPIs can still charge you and Gallery saves none",
					);
					await expect(review.getByText(/\$0\.014 per executed search query/)).toContainText(
						"separate deposit for up to 4 queries",
					);
					await expect(
						review.getByText(/Person generation settings depend on your account or region/),
					).toBeVisible();
				}
				const queue = review.getByRole("button", { name: "Queue 1 request" });
				const consents = review.getByRole("checkbox", { name: /^I accept the unknown cost/ });
				if (officialEdition) {
					await expect(queue).toBeDisabled();
					await expect(consents).toHaveCount(1);
					await expect(consents).not.toBeChecked();
					await consents.check();
				} else {
					await expect(review.getByText("Estimated $0.02 USD.")).toBeVisible();
					await expect(review.getByText(/^Feed collected .* · Expires /)).toBeVisible();
					await expect(
						review.getByText("When available, estimates use ToAPIs’ advertised global-site rate."),
					).toBeVisible();
					await expect(
						review.getByText(
							"ToAPIs says this rate depends on your account's pricing region, so yours may differ.",
						),
					).toBeVisible();
					if (edit) {
						await expect(queue).toBeDisabled();
						await expect(consents).toHaveCount(1);
						await expect(consents).toHaveAccessibleName(
							"I accept the unknown cost of the new uploads.",
						);
						await expect(consents).not.toBeChecked();
						await review
							.getByRole("checkbox", {
								name: "I accept the edit estimate. The total cost is unknown.",
							})
							.check();
						await expect(queue).toBeDisabled();
						await consents.check();
					} else await expect(consents).toHaveCount(0);
					await expect(queue).toBeEnabled();
				}
				if (reviewResponse) {
					const response = await reviewResponse;
					expect(response.ok()).toBe(true);
					const input = response.request().postDataJSON();
					const { token, batch } = await response.json();
					const claim = {
						...input,
						token,
						batch: { ...input.batch, terms: batch.terms, acceptUploadCost: false },
					};
					const post = (path: string, data: unknown) =>
						ownerRequest(page).post(origin + path, { headers: { origin }, data });
					for (const change of [
						{ task: "upscale" },
						{ task: "layer" },
						{ n: 2 },
						{ "metadata.resolution": "8K" },
					]) {
						const forced = {
							...input,
							draft: { ...input.draft, options: { ...input.draft.options, ...change } },
						};
						expect((await post("/image/review", forced)).status()).toBe(400);
						expect((await post("/image/queue", { ...claim, draft: forced.draft })).status()).toBe(
							400,
						);
					}
					await changeQuote();
					try {
						const stale = await post("/image/queue", claim);
						expect(stale.status()).toBe(409);
						expect(await stale.json()).toMatchObject({
							error: "stale",
							review: { quote: changedQuote },
						});
					} finally {
						await restoreQuote();
					}
				}
				expect(fixture.requests.length).toBe(before);
				const queued = standardText
					? page.waitForResponse((response) => new URL(response.url()).pathname === "/image/queue")
					: undefined;
				await queue.click();
				const response = await queued;
				await viewQueuedJob(page, (await response?.json())?.jobId);
				const job = page.getByRole("article");
				const open = job.getByRole("link", { name: "Open saved image" });
				await expect(open).toBeVisible({ timeout: 20_000 });
				await expect(job).not.toContainText("nano-private");
				if (model === standard) {
					await expect(job.getByText("Settled charge", { exact: true })).toBeVisible();
					await expect(
						job.getByText("6 ToAPIs credits · $0.03 USD", { exact: true }),
					).toBeVisible();
				}
				const path = (await open.getAttribute("href")) ?? "";
				expect(galleries).not.toContain(path);
				galleries.push(path);
				if (response && reviewResponse) {
					expect(response.ok()).toBe(true);
					const claim = response.request().postDataJSON();
					await changeQuote();
					try {
						const owner = ownerRequest(page);
						const current = await owner.post(`${origin}/image/review`, {
							headers: { origin },
							data: (await reviewResponse).request().postDataJSON(),
						});
						expect(current.ok()).toBe(true);
						expect(await current.json()).toMatchObject({ quote: changedQuote });
						const replay = await owner.post(`${origin}/image/queue`, {
							headers: { origin },
							data: claim,
						});
						expect(replay.ok()).toBe(true);
						expect(await replay.json()).toEqual(await response.json());
					} finally {
						await restoreQuote();
					}
				}
				expect(submissions).toHaveLength(galleries.length);
				expect(submissions.at(-1)).toEqual({
					model,
					prompt,
					size: defaultSize,
					background: "transparent",
					n: 1,
					disable_nsfw: false,
					...(officialEdition
						? {
								quality: "1K",
								metadata: { grounding: "web", systemInstruction: instruction },
							}
						: { metadata: { resolution: "1K" } }),
					...(edit && { image_urls: [reference, hosted] }),
				});
			}
		}
		expect(files.map(({ name, type }) => [name, type])).toEqual([["reference.png", "image/png"]]);
		expect(fixture.requests.filter(({ path }) => path === "/unexpected")).toEqual([]);
		await studio.stop();
		await page.clock.setFixedTime(new Date(expiredTime));
		studio = await startStudio(directory, port, false, {
			...env,
			SILUET_TEST_PROVIDER_TIME: String(expiredTime),
		});
		await page.goto(`${origin}/sign-in`);
		await signInOwner(page, origin, password);
		await page.goto(`${origin}/image`);
		await page.getByLabel("Model", { exact: true }).selectOption(`toapis:${standard}`);
		await page.getByLabel("Operation", { exact: true }).selectOption("reference-image-edit");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		await page.getByText("Use a URL", { exact: true }).first().press("Enter");
		const url = page.getByRole("textbox", { name: "HTTP or HTTPS URL for reference image 1" });
		await url.fill(reference);
		await url.press("Enter");
		const review = page.getByRole("region", { name: "Review request" });
		await review.getByRole("button", { name: "Review request", exact: true }).click();
		await expect(review.getByText(/The local rate evidence is 30 days old or older/)).toBeVisible();
		await expect(
			review.getByRole("checkbox", { name: /^I accept the unknown cost/ }).first(),
		).toBeVisible();
		await expect(review.getByRole("button", { name: "Queue 1 request" })).toBeDisabled();
		await fixture.stop();
		stopped = true;
		for (const path of galleries) {
			await page.goto(origin + path);
			await expect(page.getByText("PNG · ")).toBeVisible();
			const media = await ownerRequest(page).get(`${origin}${path}/media`);
			expect(media.headers()["content-type"]).toBe("image/png");
			expect(await media.body()).toEqual(png);
		}
		expect(submissions).toHaveLength(3);
	} finally {
		await studio?.stop();
		if (!stopped) await fixture.stop();
		await Promise.all(
			[directory, cacheHome].map((path) => rm(path, { recursive: true, force: true })),
		);
	}
});
