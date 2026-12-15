import { rm } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { poyoAccessNote } from "../../src/lib/shared/media-catalog/eligibility";
import { d4Disclosure } from "../../src/lib/shared/media-catalog/filtering";
import { jobResponses } from "../fixtures/job-responses";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { referencePng } from "../fixtures/reference-image";
import { webpFixtures } from "../fixtures/webp";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

type Body = { model: string; input: Record<string, unknown> };

/**
 * A derived text-to-image row from Queue to a verified Save, then reopened from Gallery after a
 * restart with the provider offline. `compose` fills the row's own fields after the prompt.
 */
async function journey(
	page: Page,
	model: string,
	prompt: string,
	compose: () => Promise<void>,
	cost: "unknown" | "bundled",
	provider: "poyo" | "toapis" = "poyo",
) {
	const directory = await createOwnerDirectory();
	const submitted: Body[] = [];
	const respond = jobResponses();
	const result = provider === "toapis" ? (await webpFixtures()).saves.losslessAlpha : referencePng;
	const mime = provider === "toapis" ? "image/webp" : "image/png";
	const fixtures = startProviderFixtures(async (request, path) => {
		if (path === "/media/image" && provider === "toapis")
			return new Response(result, { headers: { "content-type": mime } });
		if (path === "/toapis/models" && provider === "toapis")
			return Response.json({ success: true, object: "list", data: [{ id: model }] });
		if (path === `/${provider}/submit` && request.method === "POST")
			submitted.push(await request.clone().json());
		return respond(request, path);
	});
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	let stopped = false;
	try {
		server = await startStudio(directory, "0", false, fixtures.env);
		const { origin } = server.origin;
		const outbound: string[] = [];
		await page.route(/^https?:/, (route) => {
			if (new URL(route.request().url()).origin === origin) return route.continue();
			outbound.push(new URL(route.request().url()).hostname);
			return route.abort();
		});
		await expect.poll(server.token).not.toBe("");
		await claimOwner(page, server, crypto.randomUUID());
		await connectProvider(page, origin, provider, providerFixtureKeys[provider]);

		await page.goto(`${origin}/image`);
		await page.getByLabel("Model", { exact: true }).selectOption(`${provider}:${model}`);
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		await compose();
		const review = page.getByRole("region", { name: "Review request" });
		await review.getByRole("button", { name: "Review request" }).click();
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		// A bundled-basis row is priced until the bundled feed expires, then Review asks consent; a
		// row the feed never prices always asks.
		if (provider === "toapis") {
			await expect(
				review.getByRole("button", { name: "Check again: ToAPIs model access" }),
			).toBeVisible();
			await expect(review.getByText(/ToAPIs may use a fallback/)).toHaveCount(0);
		}
		const consent = review.getByLabel("I accept the unknown cost of this request.");
		await expect(consent.or(queue.and(page.locator(":enabled")))).not.toHaveCount(0);
		if (cost === "unknown") await expect(consent).toBeVisible();
		if (await consent.count()) {
			await expect(queue).toBeDisabled();
			await consent.check();
		}
		await queue.click();
		await viewQueuedJob(page);
		const open = page.getByRole("article").getByRole("link", { name: "Open saved image" });
		await expect(open).toBeVisible({ timeout: 20_000 });
		const path = (await open.getAttribute("href")) ?? "";
		expect(submitted).toHaveLength(1);

		// Restart with the provider offline: the saved original reopens from Gallery unchanged.
		const port = server.origin.port;
		await server.stop();
		server = undefined;
		const calls = fixtures.requests.length;
		await fixtures.stop();
		stopped = true;
		server = await startStudio(directory, port, false, fixtures.env);
		await page.goto(origin + path);
		await expect(page.getByText(provider === "toapis" ? "WebP · " : "PNG · ")).toBeVisible();
		const media = await ownerRequest(page).get(`${origin}${path}/media`);
		expect(media.headers()["content-type"]).toBe(mime);
		expect(await media.body()).toEqual(result);
		expect(fixtures.requests.length).toBe(calls);
		expect(outbound).toEqual([]);
		return submitted[0];
	} finally {
		await server?.stop();
		if (!stopped) await fixtures.stop();
		await rm(directory, { recursive: true, force: true });
	}
}

test("Qwen Image 2.1 queues once with its boolean and seed, saves the verified image and reopens offline", async ({
	page,
}) => {
	test.setTimeout(90_000);
	page.setDefaultTimeout(12_000);
	const prompt = "A glass lantern on a mossy stone, morning mist";
	const body = await journey(
		page,
		"qwen-image-2.1",
		prompt,
		async () => {
			const background = page.getByLabel("Background", { exact: true });
			const format = page.getByLabel("Output format", { exact: true });
			await expect(format.locator("option")).toHaveText(["PNG", "WEBP", "JPEG"]);
			// The combination rule disables jpeg while the background is transparent.
			await background.selectOption("transparent");
			await expect(format.locator('option[value="jpeg"]')).toBeDisabled();
			await background.selectOption("opaque");
			await expect(format.locator('option[value="jpeg"]')).toBeEnabled();
			const extend = page.getByRole("checkbox", { name: "Prompt extend" });
			await expect(extend).toBeChecked();
			await extend.uncheck();
			await page.getByLabel("Seed (optional)", { exact: true }).fill("42");
			// `auto` follows a reference image, so text-to-image never offers it.
			await expect(
				page.getByLabel("Size", { exact: true }).locator('option[value="auto"]'),
			).toHaveCount(0);
		},
		"bundled",
	);
	expect(body).toEqual({
		model: "qwen-image-2.1",
		input: {
			prompt,
			background: "opaque",
			output_format: "png",
			prompt_extend: false,
			// The largest tier (G16).
			resolution: "2K",
			seed: 42,
			size: "1:1",
			enable_safety_checker: false,
		},
	});
});

test("Seedream 5.0 Pro queues one image on its model page's evidence, saves and reopens offline", async ({
	page,
}) => {
	test.setTimeout(90_000);
	page.setDefaultTimeout(12_000);
	const prompt = "A clean science magazine cover about renewable city infrastructure";
	const body = await journey(
		page,
		"seedream-5.0-pro",
		prompt,
		async () => {
			// It starts on its larger tier (G16) and sends one image: there is no Images field.
			await expect(page.getByLabel("Resolution", { exact: true })).toHaveValue("2K");
			await expect(page.getByLabel("Images", { exact: true })).toHaveCount(0);
			await page.getByLabel("Size", { exact: true }).selectOption("16:9");
			await page.getByLabel("Output format", { exact: true }).selectOption("png");
		},
		"bundled",
	);
	expect(body).toEqual({
		model: "seedream-5.0-pro",
		input: {
			prompt,
			output_format: "png",
			resolution: "2K",
			size: "16:9",
			enable_safety_checker: false,
		},
	});
});

test("flux-dev queues once after its disclosure, access note and unknown-price consent, saves and reopens offline", async ({
	page,
}) => {
	test.setTimeout(90_000);
	page.setDefaultTimeout(12_000);
	const prompt = "A paper crane on a windowsill at dawn";
	const body = await journey(
		page,
		"flux-dev",
		prompt,
		async () => {
			const review = page.getByRole("region", { name: "Review request" });
			const size = page.getByLabel("Size", { exact: true });
			await expect(size).toHaveValue("1:1");
			await expect(size.locator("option")).toHaveText([
				"1:1",
				"1:1 HD",
				"4:3",
				"3:4",
				"16:9",
				"9:16",
			]);
			await size.selectOption("1:1 HD");
			// Open-absent: Review binds the disclosure and says nothing about a declared field.
			await expect(review.getByRole("list", { name: "Provider disclosure" })).toHaveText(
				d4Disclosure("poyo"),
			);
			await expect(review.getByText(poyoAccessNote)).toBeVisible();
			await expect(review.getByText("declares")).toHaveCount(0);
			await expect(
				review.getByText("Unknown. No local rate is available for this request."),
			).toBeVisible();
		},
		"unknown",
	);
	expect(body).toEqual({
		model: "flux-dev",
		input: { prompt, size: "1:1 HD", output_format: "png", n: 1, enable_safety_checker: false },
	});
});

test("ToAPIs H3 queues its custom size and one WebP, saves and reopens offline", async ({
	page,
}) => {
	test.setTimeout(90_000);
	page.setDefaultTimeout(12_000);
	const prompt = "Morning light on an empty platform";
	const body = await journey(
		page,
		"minimax-h3-image",
		prompt,
		async () => {
			const custom = page.getByLabel("Custom size (WIDTHxHEIGHT)", { exact: true });
			await custom.fill("1536x1024");
			await custom.fill("1536x");
			await expect(page.getByText("Left out with a custom size")).toHaveCount(2);
			await custom.fill("1536x1024");
			await custom.fill("");
			await page.getByLabel("Custom aspect ratio (W:H)", { exact: true }).fill("7:5");
			await page.getByRole("checkbox", { name: "Disable prompt enhanced" }).check();
			await custom.fill("1536x1024");
			await page.getByRole("checkbox", { name: "Aigc watermark" }).check();
			await page.getByLabel("Output format", { exact: true }).selectOption("webp");
			await page.getByLabel("Output compression (optional)", { exact: true }).fill("80");
		},
		"unknown",
		"toapis",
	);
	expect(body).toMatchObject({
		model: "minimax-h3-image",
		prompt,
		n: 1,
		size: "1536x1024",
		output_compression: 80,
		aigc_watermark: true,
		output_format: "webp",
		disable_prompt_enhanced: true,
		disable_nsfw: false,
	});
	expect(body).not.toHaveProperty("input");
	expect(body).not.toHaveProperty("resolution");
	expect(body).not.toHaveProperty("aspect_ratio");
});
