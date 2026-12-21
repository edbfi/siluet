import { rm } from "node:fs/promises";
import { expect } from "@playwright/test";
import sharp from "sharp";
import pricing from "../../pricing/v1/toapis.json";
import { decodeToapisPricingFeed } from "../../src/lib/shared/pricing/toapis-feed";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { writeReviewPricing } from "../fixtures/review-pricing";
import { startStudio } from "./built-studio";
import { chooseUrl } from "./edit-studio-fixture";
import { claimOwner, connectProvider, ownerRequest, signInOwner } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

const model = "doubao-seedream-5-0";
const models = ["doubao-seedream-5-0-pro-global", "doubao-seedream-5-0-pro", model];
const task = "tsk_img_lantern_1";
const prompt = "A glass lantern at dawn";
const feed = decodeToapisPricingFeed(pricing);
if (!feed) throw new Error("The bundled ToAPIs feed does not decode.");

test("Seedream Standard prompt optimization with web search reviews, queues and saves a verified image for offline reopen", async ({
	browser,
	page,
}) => {
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	const png = await sharp({
		create: { width: 2048, height: 2048, channels: 3, background: "#797452" },
	})
		.png()
		.toBuffer();
	const posts: unknown[] = [];
	const provider = startProviderFixtures(async (request, path) => {
		if (path === "/toapis/models")
			return Response.json({
				success: true,
				object: "list",
				data: models.map((id) => ({ id })),
			});
		const job = { id: task, object: "generation.task", model };
		if (path === "/toapis/submit") {
			posts.push(await request.json());
			return Response.json({ ...job, status: "queued", progress: 0 });
		}
		if (path === `/toapis/status/${task}`)
			return Response.json({
				...job,
				status: "completed",
				progress: 100,
				expires_at: Math.floor(Date.now() / 1000) + 2_592_000,
				result: { type: "image", data: [{ url: "https://93.184.216.34/result/image" }] },
			});
		if (path === "/media/image")
			return new Response(png, { headers: { "content-type": "image/png" } });
		return null;
	});
	const cacheHome = await createOwnerDirectory("siluet-seedream-pricing-");
	const env = { ...provider.env, XDG_CACHE_HOME: cacheHome };
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	let fixtureStopped = false;
	try {
		await writeReviewPricing(cacheHome, 0, undefined, {}, feed);
		studio = await startStudio(directory, "0", false, env);
		const { origin, port } = studio.origin;
		await page.route(/^https?:/, (route) =>
			new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
		);
		await expect.poll(studio.token).not.toBe("");
		const password = crypto.randomUUID();
		await claimOwner(page, studio, password);
		await connectProvider(page, origin, "toapis", providerFixtureKeys.toapis);
		await page.goto(`${origin}/image`);
		const picker = page.getByLabel("Model", { exact: true });
		const operation = page.getByLabel("Operation", { exact: true });
		const search = page.getByLabel("Web search (optional)", { exact: true });
		const input = page.getByLabel("Prompt optimization (optional)", { exact: true });
		for (const id of models) {
			await picker.selectOption(`toapis:${id}`);
			const choices = ["reference-image-edit", "text-to-image"];
			if (id.includes("-pro")) {
				await expect(operation.locator('option[value="sequential-image-set"]')).toHaveCount(0);
			} else choices.unshift("sequential-image-set");
			for (const choice of choices) {
				await operation.selectOption(choice);
				await expect(input).toBeVisible();
				if (id === model) await expect(search).toBeVisible();
				else await expect(search).toHaveCount(0);
			}
		}
		await expect(input.locator("option")).toHaveText(["Model default", "Standard"]);
		await expect(input).toHaveValue("");
		await expect(input).toHaveAccessibleDescription(
			"Model default leaves this option out. ToAPIs does not document the default.",
		);
		const review = page.getByRole("region", { name: "Review request" });
		const openReview = review.getByRole("button", { name: "Review request", exact: true });
		const consent = review.getByLabel("I accept the unknown cost of this request.");
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		await operation.selectOption("reference-image-edit");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		await chooseUrl(page, 1, "https://93.184.216.34/lantern.png");
		await search.selectOption("web_search");
		await openReview.click();
		await expect(consent).toBeVisible();
		const contract = review.locator("[data-studio-contract]");
		await expect(contract).toContainText(
			"ToAPIs shows web search only for doubao-seedream-5-0 text-to-image.",
		);
		await expect(contract).toContainText("Search for edits is unverified.");
		await expect(review).toContainText("does not document the price");
		await expect(consent).not.toBeChecked();
		await expect(queue).toBeDisabled();
		expect(posts).toEqual([]);

		await operation.selectOption("text-to-image");
		await page.getByLabel("Resolution", { exact: true }).selectOption("2K");
		await review.getByRole("tab", { name: "Outgoing request" }).click();
		const preview = review.locator("pre code");
		await expect(preview).not.toContainText("optimize_prompt_options");
		await input.selectOption("standard");
		await expect(preview).toContainText('"mode": "standard"');
		await input.selectOption("");
		await expect(preview).not.toContainText("optimize_prompt_options");
		await input.selectOption("standard");
		await review.getByRole("tab", { name: "Review", exact: true }).click();
		await openReview.click();
		await expect(
			review.getByText(
				/doubao-seedream-5-0 is verified.*nested object.*recording-provider fixtures.*b723fa0/,
			),
		).toBeVisible();
		await expect(review.getByText("Estimated $0.0315 USD.")).toBeVisible();
		await expect(review.getByRole("checkbox", { name: /^I accept the unknown cost/ })).toHaveCount(
			0,
		);
		await expect(search).toHaveValue("");
		await search.selectOption("web_search");
		await openReview.click();
		await expect(review.getByText(/You requested web search.*citations/)).toBeVisible();
		await expect(review).not.toContainText("$0.0315");
		await expect(consent).not.toBeChecked();
		await expect(queue).toBeDisabled();
		await consent.check();
		await queue.click();
		await viewQueuedJob(page);
		const saved = page.getByRole("link", { name: "Open saved image" });
		await expect(saved).toBeVisible({ timeout: 20_000 });
		const path = await saved.getAttribute("href");
		expect(path).toMatch(/^\/gallery\//);
		expect(posts).toEqual([
			{
				model,
				prompt,
				size: "1:1",
				metadata: {
					resolution: "2K",
					output_format: "png",
					watermark: false,
					optimize_prompt_options: { mode: "standard" },
					tools: [{ type: "web_search" }],
				},
				n: 1,
				disable_nsfw: false,
			},
		]);
		expect(
			provider.requests.filter(({ path }) => path === "/unexpected" || path.includes("upload")),
		).toEqual([]);
		await page.close();
		await studio.stop();
		await provider.stop();
		fixtureStopped = true;
		studio = await startStudio(directory, port, false, env);
		const offline = await browser.newPage();
		try {
			await offline.route(
				(url) => url.origin !== origin,
				(route) => route.abort(),
			);
			await signInOwner(offline, origin, password);
			await offline.goto(origin + path);
			await expect(offline.getByText("PNG · ")).toBeVisible();
			const media = await ownerRequest(offline).get(`${origin}${path}/media?download=1`);
			expect(media.headers()["content-type"]).toBe("image/png");
			expect(await media.body()).toEqual(png);
		} finally {
			await offline.close();
		}
		expect(posts).toHaveLength(1);
	} finally {
		await studio?.stop();
		if (!fixtureStopped) await provider.stop();
		await rm(cacheHome, { recursive: true, force: true });
		await rm(directory, { recursive: true, force: true });
	}
});
