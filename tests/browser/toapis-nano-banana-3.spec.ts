import { rm } from "node:fs/promises";
import { expect } from "@playwright/test";
import sharp from "sharp";
import pricing from "../../pricing/v1/toapis.json";
import { d4Disclosure } from "../../src/lib/shared/media-catalog/filtering";
import { decodeToapisPricingFeed } from "../../src/lib/shared/pricing/toapis-feed";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { writeReviewPricing } from "../fixtures/review-pricing";
import { startStudio } from "./built-studio";
import { claimOwner, ownerRequest, signInOwner } from "./owner-session";
import { test } from "./studio-test";

const standard = "gemini-nano-banana-3";
const official = "gemini-nano-banana-3-official";
const reference = "https://images.example.com/orchard.webp";
const hosted = "https://storage.example.com/upload.png";
const prompt = "A leaf silhouette with a transparent background";
const feed = decodeToapisPricingFeed(pricing);
if (!feed) throw new Error("The bundled ToAPIs feed does not decode.");

test("both Nano Banana 3 editions Review, Queue and save one image per ordinary operation", async ({
	page,
}) => {
	test.setTimeout(120_000);
	page.setDefaultTimeout(12_000);
	const directory = await createOwnerDirectory();
	const cacheHome = await createOwnerDirectory("siluet-nano-price-cache-");
	const { toapisExpiry } = await writeReviewPricing(cacheHome, 0, undefined, {}, feed);
	const expiredTime = toapisExpiry + 1_000;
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
			return Response.json({
				id,
				object,
				model: submissions[Number(index) - 1].model,
				status: "completed",
				progress: 100,
				expires_at: Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60,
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
			for (const operation of ["text-to-image", "reference-image-edit"]) {
				const edit = operation === "reference-image-edit";
				const local = edit && model === official;
				const officialEdition = model === official;
				await page.goto(`${origin}/image`);
				await page.getByLabel("Model", { exact: true }).selectOption(`toapis:${model}`);
				await page.getByLabel("Operation", { exact: true }).selectOption(operation);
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
				if (officialEdition) {
					await page.getByLabel("Grounding", { exact: true }).selectOption("web");
					await expect(personGeneration).toHaveValue("");
					await expect(personGeneration.locator("option")).toHaveText([
						"Model default",
						"ALLOW_ALL",
						"ALLOW_ADULT",
						"ALLOW_NONE",
					]);
					if (edit) await personGeneration.selectOption("ALLOW_ADULT");
				} else {
					await expect(personGeneration).toHaveCount(0);
				}
				if (edit) {
					await page.getByText("Use a URL", { exact: true }).first().press("Enter");
					const url = page.getByRole("textbox", {
						name: "HTTP or HTTPS URL for reference image 1",
					});
					await url.fill(reference);
					await url.press("Enter");
				}
				if (local) {
					const file = page.getByLabel("Reference image 2", { exact: true });
					await file.setInputFiles({ name: "orchard.png", mimeType: "image/png", buffer: png });
					await expect(file).toHaveAccessibleDescription(/Cleaned copy ready/);
				}
				if (local) await size.selectOption("16:9");
				const before = fixture.requests.length;
				const review = page.getByRole("region", { name: "Review request" });
				await review.getByRole("button", { name: "Review request", exact: true }).click();
				await expect(
					review.getByText("PNG, as the provider documents for this model.", { exact: true }),
				).toBeVisible();
				await expect(review.getByText(d4Disclosure("toapis"), { exact: true })).toBeVisible();
				if (edit && !officialEdition)
					await expect(
						review.getByText(/automatic aspect ratio matching at Auto size/),
					).toBeVisible();
				if (local) await expect(review.getByText(/With Auto size/)).toHaveCount(0);
				await expect(review.getByText(/8K is unavailable/)).toContainText(
					officialEdition ? "exceed Gallery's limits" : "does not document its output dimensions",
				);
				if (officialEdition) {
					await expect(review.getByText(/\$0\.014 per executed search query/)).toContainText(
						"up to 4 queries",
					);
					await expect(
						review.getByText(/Person generation settings depend on your account or region/),
					).toBeVisible();
				}
				const queue = review.getByRole("button", { name: "Queue 1 request" });
				const consents = review.getByRole("checkbox", { name: /^I accept the unknown cost/ });
				if (officialEdition) {
					await expect(queue).toBeDisabled();
					await expect(consents.first()).toBeVisible();
					for (const consent of await consents.all()) await consent.check();
				} else {
					await expect(review.getByText("Estimated $0.02 USD.")).toBeVisible();
					await expect(review.getByText(/^Feed collected .* · Expires /)).toBeVisible();
					await expect(consents).toHaveCount(0);
					await expect(queue).toBeEnabled();
				}
				expect(fixture.requests.length).toBe(before);
				await queue.click();
				await expect(page).toHaveURL(/\/jobs/);
				const open = page
					.getByRole("article")
					.first()
					.getByRole("link", { name: "Open saved image" });
				await expect(open).toBeVisible({ timeout: 20_000 });
				const path = (await open.getAttribute("href")) ?? "";
				expect(galleries).not.toContain(path);
				galleries.push(path);
				expect(submissions).toHaveLength(galleries.length);
				expect(submissions.at(-1)).toEqual({
					model,
					prompt,
					size: local ? "16:9" : defaultSize,
					background: "transparent",
					n: 1,
					disable_nsfw: false,
					...(officialEdition
						? {
								quality: "1K",
								metadata: { grounding: "web", ...(edit && { personGeneration: "ALLOW_ADULT" }) },
							}
						: { metadata: { resolution: "1K" } }),
					...(edit && { image_urls: local ? [reference, hosted] : [reference] }),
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
		expect(submissions).toHaveLength(4);
	} finally {
		await studio?.stop();
		if (!stopped) await fixture.stop();
		await Promise.all(
			[directory, cacheHome].map((path) => rm(path, { recursive: true, force: true })),
		);
	}
});
