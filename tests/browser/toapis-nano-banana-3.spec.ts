import { rm } from "node:fs/promises";
import { expect } from "@playwright/test";
import sharp from "sharp";
import {
	pricingCachePath,
	readLocalPricing,
} from "../../src/lib/server/services/pricing/local-feed";
import { d4Disclosure } from "../../src/lib/shared/media-catalog/filtering";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { writeReviewPricing } from "../fixtures/review-pricing";
import { standard, standardPricing } from "../fixtures/toapis-standard-pricing";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest, signInOwner } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

const consent =
	"I accept the unknown total, including charges for multiple images that Gallery cannot save.";
const unit = "$0.02 (about 4 ToAPIs credits) per delivered image";
const official = "gemini-nano-banana-3-official";
const reference = "https://images.example.com/orchard.webp";
const second = "https://images.example.com/leaf.png";
const hosted = "https://storage.example.com/upload.png";
const editPrompt = "Combine the orchard and leaf into a poster on ivory paper";

test("Nano Banana 3 saves Standard text and edits, while Official stays Review only", async ({
	page,
	browserName,
}) => {
	// Exercise both accepted v1 shapes in the built app.
	const feed = standardPricing(browserName === "firefox" ? undefined : "delivered");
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
	const changedQuote = {
		status: "unknown",
		advertisedUnitRate: { unit: "delivered-image", usd: "0.03" },
	};
	const png = await sharp({
		create: { width: 1024, height: 1024, channels: 4, background: "#738c4877" },
	})
		.png()
		.toBuffer();
	const originals = {
		png,
		jpeg: await sharp(png).flatten({ background: "ivory" }).jpeg().toBuffer(),
	};
	type Submission = { model: string; output_format: keyof typeof originals };
	const submissions: Submission[] = [];
	const files: File[] = [];
	let downloads = 0;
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
			const body = (await request.json()) as Submission;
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
			const { model, output_format } = submissions[Number(index) - 1];
			const count = index === "4" ? 2 : 1;
			return Response.json({
				id,
				object,
				model,
				status: "completed",
				progress: 100,
				expires_at: Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60,
				usage: { charge_type: "per_image", results: count },
				billing: {
					status: "settled",
					credits: count === 2 ? "16" : "6",
					cost_usd: count === 2 ? "0.08" : "0.03",
				},
				result: {
					type: "image",
					data: Array.from({ length: count }, (_, i) => ({
						url: `https://93.184.216.34/result/image?format=${output_format}&position=${i}`,
						output_format,
					})),
				},
			});
		}
		if (
			path === "/media/image" &&
			!request.headers.has("authorization") &&
			!request.headers.has("cookie")
		) {
			downloads++;
			const format = new URL(request.url).searchParams.get("format");
			if (format !== "png" && format !== "jpeg") return null;
			return new Response(originals[format], { headers: { "content-type": `image/${format}` } });
		}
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
		await connectProvider(page, origin, "toapis", providerFixtureKeys.toapis);
		const galleries = new Map<string, keyof typeof originals>();
		await page.goto(`${origin}/image`);
		const calls = fixture.requests.length;
		const picker = page.getByLabel("Model", { exact: true });
		await picker.selectOption(`toapis:${official}`);
		const held = page.getByRole("region", { name: "Review request" });
		await expect(held.getByRole("status")).toHaveText(
			"Review only. ToAPIs does not document this model at api.toapis.com. Siluet sends nothing for this model.",
		);
		await expect(held.getByRole("definition").last()).toContainText("Text to image");
		await expect(held.getByRole("definition").last()).toContainText("Reference image edit");
		await expect(page.getByRole("button", { name: /^Queue/ })).toHaveCount(0);
		await expect(page.getByRole("button", { name: "Review request" })).toHaveCount(0);
		await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveCount(0);
		expect(fixture.requests).toHaveLength(calls);
		for (const source of ["text", "urls", "mixed"]) {
			const edit = source !== "text";
			const mixed = source === "mixed";
			const operation = edit ? "reference-image-edit" : "text-to-image";
			const prompt = edit ? editPrompt : "A leaf silhouette with a transparent background";
			const output = edit ? "jpeg" : "png";
			if (edit) await page.goto(`${origin}/image`);
			await picker.selectOption(`toapis:${standard}`);
			await page.getByLabel("Operation", { exact: true }).selectOption(operation);
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
			const tier = page.getByLabel("Resolution", { exact: true });
			const size = page.getByLabel("Size", { exact: true });
			const defaultSize = edit ? "auto" : "1:1";
			await expect(size).toHaveValue(defaultSize);
			await expect(tier).toHaveValue("4K");
			await expect(tier.locator("option")).toHaveText(["1K", "2K", "4K"]);
			await tier.selectOption("1K");
			const search = page.getByLabel("Search", { exact: true });
			const reasoning = page.getByLabel("Reasoning", { exact: true });
			const detail = page.getByLabel("Reference detail", { exact: true });
			await expect(search).toHaveValue("none");
			await expect(search.locator("option")).toHaveText([
				"Off",
				"Web search",
				"Image search",
				"Web and image search",
			]);
			await expect(reasoning).toHaveValue("auto");
			await reasoning.selectOption(edit ? "high" : "min");
			await search.selectOption(edit ? "web_image" : "web");
			if (edit) {
				await expect(detail).toHaveValue("ultra_high");
				await detail.selectOption("medium");
			} else await expect(detail).toHaveCount(0);
			const background = page.getByLabel("Background", { exact: true });
			const format = page.getByLabel("Output format", { exact: true });
			const jpeg = format.locator('option[value="jpeg"]');
			await expect(format).toHaveValue("png");
			await expect(format.locator("option")).toHaveText(["PNG", "JPEG"]);
			await expect(background).toHaveValue("auto");
			await format.selectOption("jpeg");
			await expect(format).toHaveValue("jpeg");
			await background.selectOption("transparent");
			await expect(format).toHaveValue("png");
			await expect(page.locator("[data-option-status]")).toHaveText(
				"Output format changed to png: transparent uses png.",
			);
			await expect(jpeg).toBeDisabled();
			const personGeneration = page.getByLabel("Person generation (optional)", { exact: true });
			const system = page.getByRole("textbox", { name: "System instruction (optional)" });
			await expect(personGeneration).toHaveCount(0);
			await expect(system).toHaveCount(0);
			if (edit) {
				await background.selectOption("opaque");
				await expect(jpeg).toBeEnabled();
				await format.selectOption("jpeg");
				await page.getByText("Use a URL", { exact: true }).first().press("Enter");
				const url = page.getByRole("textbox", {
					name: "HTTP or HTTPS URL for reference image 1",
				});
				await url.fill(reference);
				await url.press("Enter");
				if (mixed) {
					const file = page.getByLabel("Reference image 2", { exact: true });
					await file.setInputFiles({ name: "orchard.png", mimeType: "image/png", buffer: png });
					await expect(file).toHaveAccessibleDescription(/Cleaned copy ready/);
				} else {
					await page.getByText("Use a URL", { exact: true }).last().press("Enter");
					const next = page.getByLabel("HTTP or HTTPS URL for reference image 2", { exact: true });
					await next.fill(second);
					await next.press("Enter");
				}
			}
			const before = fixture.requests.length;
			const review = page.getByRole("region", { name: "Review request" });
			const reviewPath = mixed ? "/image/file-review" : "/image/review";
			const queuePath = mixed ? "/image/file-queue" : "/image/queue";
			// The draft preview prices the same wire body without calling Review.
			await expect(review.getByText(unit)).toBeVisible();
			const reviewResponse = page.waitForResponse(origin + reviewPath);
			await review.getByRole("button", { name: "Review request", exact: true }).click();
			await expect(review.getByText(d4Disclosure("toapis"), { exact: true })).toBeVisible();
			if (edit)
				await expect(
					review.getByText(/automatic aspect ratio matching at Auto size/),
				).toBeVisible();
			await expect(review.getByText(/8K is unavailable/)).toContainText(
				"Under the standard limit for this operation, Gallery saves images up to 20 megapixels.",
			);
			const queue = review.getByRole("button", { name: "Queue 1 request" });
			const charge = review.getByRole("checkbox", { name: consent, exact: true });
			await expect(charge).not.toBeChecked();
			await expect(queue).toBeDisabled();
			await expect(review.locator("[data-studio-expected-type]")).toContainText(
				edit ? "JPEG, requested as jpeg" : "PNG, requested as png",
			);
			await expect(review.getByText(unit)).toContainText("Total unknown.");
			await expect(review.getByText(/no surcharge for search/)).toContainText("no citation links");
			await expect(review).not.toContainText(/per query|deposit/i);
			await expect(review.getByText(/up to 30 images/)).toContainText("Gallery saves none");
			await expect(review.getByRole("link", { name: "ToAPIs model guide" })).toHaveAttribute(
				"href",
				`https://toapis.com/model-guide/${standard}`,
			);
			await expect(review.locator("[data-studio-price]")).not.toContainText(
				/per request|initial batch|at most|million total tokens/i,
			);
			await expect(review.getByText(/^Feed collected .* · Expires /)).toBeVisible();
			await expect(
				review.getByText("When available, estimates use ToAPIs’ advertised global-site rate."),
			).toBeVisible();
			await expect(
				review.getByText(
					"ToAPIs says this rate depends on your account's pricing region, so yours may differ.",
				),
			).toBeVisible();
			await charge.check();
			const upload = review.getByRole("checkbox", {
				name: "I accept the unknown cost of the new uploads.",
			});
			if (mixed) {
				await expect(queue).toBeDisabled();
				await expect(upload).not.toBeChecked();
				await upload.check();
			} else await expect(upload).toHaveCount(0);
			await expect(queue).toBeEnabled();
			const reviewed = await reviewResponse;
			expect(reviewed.ok()).toBe(true);
			const input = reviewed.request().postDataJSON();
			const { token, batch, files: renewed } = await reviewed.json();
			const claim = {
				...input,
				token,
				acceptUnknown: true,
				batch: { ...input.batch, terms: batch.terms, acceptUploadCost: mixed },
			};
			if (mixed) claim.draft.references[1] = { kind: "file", stage: renewed[0].stage };
			const post = (path: string, data: unknown) =>
				ownerRequest(page).post(origin + path, { headers: { origin }, data });
			expect((await post(queuePath, { ...claim, acceptUnknown: false })).status()).toBe(400);
			if (mixed) {
				const draft = {
					...claim.draft,
					options: { ...claim.draft.options, background: "transparent", output_format: "jpeg" },
				};
				expect((await post(reviewPath, { ...input, draft })).status()).toBe(400);
				expect((await post(queuePath, { ...claim, draft })).status()).toBe(400);
				const changed = {
					...claim.draft,
					options: { ...claim.draft.options, "metadata.thinkingConfig": "medium" },
				};
				expect((await post(queuePath, { ...claim, draft: changed })).status()).toBe(400);
				const noUpload = { ...claim, batch: { ...claim.batch, acceptUploadCost: false } };
				expect((await post(queuePath, noUpload)).status()).toBe(409);
			} else if (!edit) {
				for (const change of [
					{ task: "upscale" },
					{ task: "layer" },
					{ task: "svg_layering" },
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
			}
			await changeQuote();
			try {
				const stale = await post(queuePath, claim);
				expect(stale.status()).toBe(409);
				if (!edit)
					expect(await stale.json()).toMatchObject({
						error: "stale",
						review: { quote: changedQuote, requiresConsent: true, acceptUnknown: false },
					});
			} finally {
				await restoreQuote();
			}
			expect(fixture.requests.length).toBe(before);
			const queued = page.waitForResponse(origin + queuePath);
			await queue.click();
			const response = await queued;
			expect(response.request().postDataJSON()).toEqual(claim);
			await viewQueuedJob(page, (await response.json()).jobId);
			const job = page.getByRole("article");
			await expect(job.getByText(unit)).toBeVisible();
			await expect(job.getByText(/pricing region/)).toBeVisible();
			const open = job.getByRole("link", { name: "Open saved image" });
			await expect(open).toBeVisible({ timeout: 20_000 });
			await expect(job.getByText("Settled charge", { exact: true })).toBeVisible();
			await expect(job.getByText("6 ToAPIs credits · $0.03 USD", { exact: true })).toBeVisible();
			const path = (await open.getAttribute("href")) ?? "";
			expect(galleries.has(path)).toBe(false);
			galleries.set(path, output);
			if (!edit) {
				expect(response.ok()).toBe(true);
				await changeQuote();
				try {
					const owner = ownerRequest(page);
					const current = await owner.post(`${origin}/image/review`, {
						headers: { origin },
						data: input,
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
			expect(submissions).toHaveLength(galleries.size);
			expect(submissions.at(-1)).toEqual({
				model: standard,
				prompt,
				size: defaultSize,
				background: edit ? "opaque" : "transparent",
				output_format: output,
				n: 1,
				disable_nsfw: false,
				metadata: {
					resolution: "1K",
					grounding: edit ? "web_image" : "web",
					thinkingConfig: { thinkingLevel: edit ? "high" : "min" },
					...(edit && { media_resolution: "medium" }),
				},
				...(edit && { image_urls: [reference, mixed ? hosted : second] }),
			});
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
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(editPrompt);
		await page.getByText("Use a URL", { exact: true }).first().press("Enter");
		const url = page.getByRole("textbox", { name: "HTTP or HTTPS URL for reference image 1" });
		await url.fill(reference);
		await url.press("Enter");
		const review = page.getByRole("region", { name: "Review request" });
		await review.getByRole("button", { name: "Review request", exact: true }).click();
		await expect(review.getByText(/The local rate evidence is 30 days old or older/)).toBeVisible();
		await expect(review.getByText(/up to 30 images/)).toContainText("Gallery saves none");
		await expect(review.locator("[data-studio-price]")).not.toContainText("$");
		const expiredConsent = review.getByRole("checkbox", { name: consent, exact: true });
		await expect(expiredConsent).not.toBeChecked();
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		await expect(queue).toBeDisabled();
		await expiredConsent.check();
		await queue.click();
		await viewQueuedJob(page);
		const heldJob = page.getByRole("article");
		await expect(heldJob.getByText(/more than one image for a one-image request/)).toBeVisible({
			timeout: 20_000,
		});
		await expect(heldJob.getByText("16 ToAPIs credits · $0.08 USD")).toBeVisible();
		await expect(heldJob.getByRole("link", { name: "Open saved image" })).toHaveCount(0);
		await expect(heldJob.getByRole("button", { name: /Save|Retry download/ })).toHaveCount(0);
		expect(downloads).toBe(3);
		expect(submissions[3]).toMatchObject({ model: standard, n: 1, image_urls: [reference] });
		expect(submissions[3]).not.toHaveProperty("task");
		await fixture.stop();
		stopped = true;
		for (const [path, format] of galleries) {
			await page.goto(origin + path);
			await expect(page.getByText(`${format.toUpperCase()} · `)).toBeVisible();
			const media = await ownerRequest(page).get(`${origin}${path}/media`);
			expect(media.headers()["content-type"]).toBe(`image/${format}`);
			expect(await media.body()).toEqual(originals[format]);
		}
		expect(submissions).toHaveLength(4);
	} finally {
		await studio?.stop();
		if (!stopped) await fixture.stop();
		await Promise.all(
			[directory, cacheHome].map((path) => rm(path, { recursive: true, force: true })),
		);
	}
});
