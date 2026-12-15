import { rm } from "node:fs/promises";
import { expect, type Locator, type Page } from "@playwright/test";
import sharp from "sharp";
import bundled from "../../pricing/v1/poyo.json";
import { d4Acknowledgement } from "../../src/lib/shared/media-catalog/filtering";
import { creditUnits, formatCredits } from "../../src/lib/shared/pricing/decimal";
import { bundledPricingHome } from "../fixtures/derived-pricing";
import { jobResponses } from "../fixtures/job-responses";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { claimOwner, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

type Submitted = { model: string; input: Record<string, unknown> };

/**
 * A built studio with Poyo.ai connected through the fixtures, on the Image Studio page. Its pricing
 * cache holds the bundled pair reconfirmed now, so quotes neither age with the bundle nor read the
 * host's own cache.
 */
async function withConnectedStudio(
	page: Page,
	run: (
		origin: string,
		submitted: Submitted[],
		restartOffline: () => Promise<void>,
	) => Promise<void>,
	override?: (path: string) => Response | undefined,
) {
	const directory = await createOwnerDirectory();
	const cacheHome = await bundledPricingHome();
	const submitted: Submitted[] = [];
	const respond = jobResponses();
	const fixture = startProviderFixtures(async (request, path) => {
		if (path === "/poyo/submit" && request.method === "POST")
			submitted.push(await request.clone().json());
		return override?.(path) ?? respond(request, path);
	});
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	let offline = false;
	try {
		server = await startStudio(directory, "0", false, {
			...fixture.env,
			XDG_CACHE_HOME: cacheHome,
		});
		const { origin } = server.origin;
		const outbound: string[] = [];
		await page.route(/^https?:/, (route) => {
			if (new URL(route.request().url()).origin === origin) return route.continue();
			outbound.push(new URL(route.request().url()).hostname);
			return route.abort();
		});
		await expect.poll(server.token).not.toBe("");
		await claimOwner(page, server, crypto.randomUUID());
		const connected = await ownerRequest(page).post(`${origin}/settings/providers/poyo?/connect`, {
			headers: { origin, accept: "text/html" },
			form: { provider: "poyo", key: providerFixtureKeys.poyo },
		});
		expect(connected.ok()).toBe(true);
		await page.goto(`${origin}/image`);
		await run(origin, submitted, async () => {
			if (!server) throw new Error("Missing studio");
			const port = server.origin.port;
			await server.stop();
			server = undefined;
			await fixture.stop();
			offline = true;
			server = await startStudio(directory, port, false, {
				...fixture.env,
				XDG_CACHE_HOME: cacheHome,
			});
		});
		expect(outbound).toEqual([]);
	} finally {
		await server?.stop();
		if (!offline) await fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(cacheHome, { recursive: true, force: true });
	}
}

const styleOf = (locator: Locator) =>
	locator.evaluate((node) => {
		const { color, fontSize, display, gap, alignItems } = getComputedStyle(node);
		return { color, fontSize, display, gap, alignItems };
	});

test("a closed-absent row composes its optional fields and resets, quotes at most its reserve, and Queue needs only the acknowledgement", async ({
	page,
}) => {
	test.setTimeout(90_000);
	page.setDefaultTimeout(12_000);
	await withConnectedStudio(page, async (_origin, submitted) => {
		const model = page.getByLabel("Model", { exact: true });
		await model.selectOption("poyo:gpt-image-2.6-flare");
		const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
		await prompt.fill("A lighthouse at dusk");
		// Documented preselects, never values[0] by accident.
		await expect(page.getByLabel("Complexity", { exact: true })).toHaveValue("high");
		await expect(page.getByLabel("Moderation", { exact: true })).toHaveValue("auto");
		// output_compression is optional with its own help and no seed wording, and refused beside png.
		const compression = page.getByLabel("Output compression (optional)", { exact: true });
		await expect(compression).toBeDisabled();
		await expect(
			page.getByText(
				"Leave it empty for the model default: the upstream default compression applies.",
			),
		).toBeVisible();
		await expect(page.getByText("Leave it empty for a random seed.")).toHaveCount(0);
		await page.getByLabel("Output format", { exact: true }).selectOption("webp");
		await expect(compression).toBeEnabled();

		// A prior 2K resets to 1K when Size becomes auto, as Poyo.ai's page does; auto is never
		// disabled by a resolution, and with auto Resolution offers only 1K.
		const size = page.getByLabel("Size", { exact: true });
		const resolution = page.getByLabel("Resolution", { exact: true });
		await resolution.selectOption("2K");
		await expect(size.locator('option[value="auto"]')).toBeEnabled();
		await size.selectOption("auto");
		await expect(resolution).toHaveValue("1K");
		await expect(page.locator("[data-option-status]")).toHaveText(
			"Resolution changed to 1K: auto uses 1K.",
		);
		for (const tier of ["2K", "4K"])
			await expect(resolution.locator(`option[value="${tier}"]`)).toBeDisabled();
		const review = page.getByRole("region", { name: "Review request" });
		await expect(review.locator("[data-studio-billed-tier]")).toHaveText(
			"Poyo.ai bills auto at the 1K tier.",
		);

		// Review quotes the bundled reserve at 1K high as a maximum, so the acknowledgement is the
		// only checkbox; the hint names it.
		await review.getByRole("button", { name: "Review request" }).click();
		const reserve = formatCredits(
			creditUnits(bundled.rates["gpt-image-2.6-flare"].table["1K"].high),
		);
		await expect(review.getByText(`At most ${reserve} Poyo.ai credits per request`)).toBeVisible();
		const acknowledgement = review.getByLabel(d4Acknowledgement("both"), { exact: true });
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		const hint = page.getByText(/^(Confirm|Ready to queue)/);
		await expect(review.getByRole("checkbox")).toHaveCount(1);
		await expect(acknowledgement).not.toBeChecked();
		await expect(queue).toBeDisabled();
		await expect(hint).toHaveText("Confirm that filtering is up to Poyo.ai before queuing.");

		// A fresh Review token clears the acknowledgement.
		await acknowledgement.check();
		await prompt.fill("A lighthouse at dawn");
		await review.getByRole("button", { name: "Review request" }).click();
		await expect(acknowledgement).not.toBeChecked();
		await acknowledgement.check();
		await expect(hint).toHaveText("Ready to queue.");
		await queue.click();
		await viewQueuedJob(page);
		// One POST, without the filtering field.
		expect(submitted).toEqual([
			{
				model: "gpt-image-2.6-flare",
				input: {
					prompt: "A lighthouse at dawn",
					background: "auto",
					complexity: "high",
					moderation: "auto",
					output_format: "webp",
					quality: "high",
					resolution: "1K",
					size: "auto",
				},
			},
		]);
	});
});

test("optional enums start on Model default, and a MAI 2.7 edit states the size it follows", async ({
	page,
}) => {
	test.setTimeout(60_000);
	page.setDefaultTimeout(12_000);
	await withConnectedStudio(page, async () => {
		const model = page.getByLabel("Model", { exact: true });
		await model.selectOption("poyo:ideogram-v4.6");
		const background = page.getByLabel("Background (optional)", { exact: true });
		await expect(background).toHaveValue("");
		await expect(background.locator("option").first()).toHaveText("Model default");
		await expect(
			page.getByText("Leave it empty for the model default: the model chooses the background."),
		).toBeVisible();

		await model.selectOption("poyo:mai-image-2.7");
		await page.getByLabel("Operation", { exact: true }).selectOption("reference-image-edit");
		const size = page.getByLabel("Size (optional)", { exact: true });
		await expect(size).toHaveValue("");
		const review = page.getByRole("region", { name: "Review request" });
		await expect(review.locator("[data-studio-default]")).toHaveText(
			"Size left out: the output follows the aspect ratio of the first reference image at about 1 megapixel.",
		);
		await size.selectOption("16:9");
		await expect(review.locator("[data-studio-default]")).toHaveCount(0);
		// Choosing Custom asks for a size instead of keeping 16:9, and clearing a typed size goes
		// back to Model default, never to a listed ratio.
		const typed = page.getByLabel("Custom size (WIDTHxHEIGHT)", { exact: true });
		await size.selectOption("custom");
		await expect(size).toHaveValue("custom");
		await typed.fill("2048x1536");
		await typed.fill("");
		await expect(size).toHaveValue("");
		await expect(review.locator("[data-studio-default]")).toHaveText(
			"Size left out: the output follows the aspect ratio of the first reference image at about 1 megapixel.",
		);
		// MAI 2.6 edits drop size and resolution: "Ignored when image_urls is provided".
		await model.selectOption("poyo:mai-image-2.6");
		await page.getByLabel("Operation", { exact: true }).selectOption("reference-image-edit");
		await expect(page.getByLabel("Size", { exact: true })).toHaveCount(0);
		await expect(page.getByLabel("Resolution", { exact: true })).toHaveCount(0);
		// An Ideogram edit keeps one source image slot, and its reference images in their own group.
		await model.selectOption("poyo:ideogram-v4.6-edit");
		await expect(page.getByRole("group", { name: "Source image", exact: true })).toBeVisible();
		await expect(page.getByLabel("Source image", { exact: true })).toBeVisible();
		await expect(
			page.getByRole("group", { name: "Reference images, up to 4 (optional)", exact: true }),
		).toBeVisible();
	});
});

test("mai-image-2.7 asks for the acknowledgement and the consent, queues a custom 2048x1536 size, saves it and reopens it offline", async ({
	page,
}) => {
	test.setTimeout(120_000);
	page.setDefaultTimeout(15_000);
	// The result the fixture delivers is exactly the custom size the request asked for.
	const custom = await sharp({
		create: { width: 2048, height: 1536, channels: 3, background: { r: 40, g: 90, b: 120 } },
	})
		.png()
		.toBuffer();
	const directory = await createOwnerDirectory();
	const submitted: Submitted[] = [];
	const respond = jobResponses();
	const fixtures = startProviderFixtures(async (request, path) => {
		if (path === "/poyo/submit" && request.method === "POST")
			submitted.push(await request.clone().json());
		if (path === "/media/image")
			return new Response(new Uint8Array(custom), { headers: { "content-type": "image/png" } });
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
		const connected = await ownerRequest(page).post(`${origin}/settings/providers/poyo?/connect`, {
			headers: { origin, accept: "text/html" },
			form: { provider: "poyo", key: providerFixtureKeys.poyo },
		});
		expect(connected.ok()).toBe(true);

		await page.goto(`${origin}/image`);
		await page.getByLabel("Model", { exact: true }).selectOption("poyo:mai-image-2.7");
		const prompt = "A tidal pool at low tide, seen from above";
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		await page.getByLabel("Size", { exact: true }).selectOption("custom");
		await page.getByLabel("Custom size (WIDTHxHEIGHT)", { exact: true }).fill("2048x1536");
		const review = page.getByRole("region", { name: "Review request" });
		// The verified class is named on Review.
		await expect(review.locator("[data-studio-contract]")).toContainText(
			"mai-image-2.7 is verified on Poyo.ai for custom size options.",
		);
		// Its price stays unknown, so Review asks for the acknowledgement beside the consent; the
		// hint names what is missing.
		await review.getByRole("button", { name: "Review request" }).click();
		const acknowledgement = review.getByLabel(d4Acknowledgement("both"), { exact: true });
		const consent = review.getByLabel("I accept the unknown cost of this request.");
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		const hint = page.getByText(/^(Confirm|Ready to queue)/);
		await expect(acknowledgement).not.toBeChecked();
		await expect(queue).toBeDisabled();
		await expect(hint).toHaveText(
			"Confirm that filtering is up to Poyo.ai and the unknown cost before queuing.",
		);
		await consent.check();
		await expect(hint).toHaveText("Confirm that filtering is up to Poyo.ai before queuing.");
		await expect(queue).toBeDisabled();
		await consent.uncheck();
		await acknowledgement.check();
		await expect(hint).toHaveText("Confirm the unknown cost before queuing.");
		await expect(queue).toBeDisabled();
		// Both checkboxes take the consent's Panda styles on the built page.
		expect(await styleOf(acknowledgement.locator(".."))).toEqual(
			await styleOf(consent.locator("..")),
		);
		await consent.check();
		await expect(hint).toHaveText("Ready to queue.");
		await queue.click();
		await viewQueuedJob(page);
		const open = page.getByRole("article").getByRole("link", { name: "Open saved image" });
		await expect(open).toBeVisible({ timeout: 20_000 });
		const path = (await open.getAttribute("href")) ?? "";
		// One POST, with the custom size and without the filtering field.
		expect(submitted).toEqual([
			{
				model: "mai-image-2.7",
				input: {
					prompt,
					background: "opaque",
					output_format: "png",
					// The largest tier (G16), which a custom size keeps.
					resolution: "2K",
					size: "2048x1536",
				},
			},
		]);

		// Restart with the provider offline: the verified original reopens from Gallery unchanged.
		const port = server.origin.port;
		await server.stop();
		server = undefined;
		const calls = fixtures.requests.length;
		await fixtures.stop();
		stopped = true;
		server = await startStudio(directory, port, false, fixtures.env);
		await page.goto(origin + path);
		await expect(page.getByText("PNG · ")).toBeVisible();
		const media = await ownerRequest(page).get(`${origin}${path}/media`);
		expect(media.headers()["content-type"]).toBe("image/png");
		const saved = await media.body();
		expect(saved).toEqual(custom);
		expect(await sharp(saved).metadata()).toMatchObject({ width: 2048, height: 1536 });
		expect(fixtures.requests.length).toBe(calls);
		expect(outbound).toEqual([]);
	} finally {
		await server?.stop();
		if (!stopped) await fixtures.stop();
		await rm(directory, { recursive: true, force: true });
	}
});

test("gpt-image-2's composer: a valid custom size disables 1K and resets it to 2K, and 4K needs a 3840-pixel edge", async ({
	page,
}) => {
	test.setTimeout(60_000);
	page.setDefaultTimeout(12_000);
	await withConnectedStudio(page, async () => {
		await page.getByLabel("Model", { exact: true }).selectOption("poyo:gpt-image-2");
		const size = page.getByLabel("Size", { exact: true });
		const resolution = page.getByLabel("Resolution", { exact: true });
		const typed = page.getByLabel("Custom size (WIDTHxHEIGHT)", { exact: true });
		// Choosing Custom drops the listed size: the field asks for one instead of sending the old ratio.
		await size.selectOption("custom");
		await expect(typed).toHaveValue("");
		await expect(size).toHaveValue("custom");
		await expect(
			page.getByText("Choose a listed size, or type WIDTHxHEIGHT as two whole numbers."),
		).toBeVisible();
		await size.selectOption("1:1");
		await resolution.selectOption("1K");
		await typed.fill("2048x1536");
		await expect(resolution).toHaveValue("2K");
		await expect(page.locator("[data-option-status]")).toHaveText(
			"Resolution changed to 2K: 2048x1536 uses 2K.",
		);
		await expect(resolution.locator('option[value="1K"]')).toBeDisabled();
		await expect(resolution.locator('option[value="4K"]')).toBeDisabled();
		await typed.fill("3840x2160");
		await expect(resolution.locator('option[value="4K"]')).toBeEnabled();
		await resolution.selectOption("4K");
		await expect(resolution).toHaveValue("4K");
	});
});

test("Recraft raster colors survive Run again and Standard saves a WebP for offline reopen", async ({
	page,
}) => {
	test.setTimeout(120_000);
	page.setDefaultTimeout(10_000);
	const pixels = await sharp({
		create: { width: 16, height: 16, channels: 3, background: "#ffcc33" },
	})
		.webp()
		.toBuffer();
	let reject = true;
	await withConnectedStudio(
		page,
		async (origin, submitted, restartOffline) => {
			const model = page.getByLabel("Model", { exact: true });
			const palette = page.getByLabel("Preferred palette (optional)", { exact: true });
			const background = page.getByLabel("Preferred background (optional)", { exact: true });
			const review = page.getByRole("region", { name: "Review request" });
			const open = review.getByRole("button", { name: "Review request", exact: true });
			const prompt = "A paper lantern";
			const submit = async () => {
				await open.click();
				const confirm = review.getByLabel(d4Acknowledgement("both"), { exact: true });
				const queue = review.getByRole("button", { name: "Queue 1 request" });
				await expect(confirm).not.toBeChecked();
				await expect(queue).toBeDisabled();
				await confirm.check();
				await queue.click();
				await expect(review.getByRole("link", { name: "View job" })).toBeVisible();
				await palette.fill("#001122,#ffcc33,#ffcc33");
				await expect(review).toContainText("Starts a new batch.");
				await palette.fill("#ffcc33,#001122,#ffcc33");
				await background.fill("#a0b1c2");
				await expect(review).toContainText("Adds job 2 to this batch.");
				await viewQueuedJob(page);
			};
			await model.selectOption("poyo:recraft-v4.1");
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
			await palette.fill("#ffcc33,,#ffaa22");
			await expect(page.getByText("Enter color 2 as #RRGGBB.")).toBeVisible();
			await background.fill("#00ffff");
			await model.selectOption("poyo:mai-image-2.7");
			await expect(palette).toHaveCount(0);
			await expect(background).toHaveCount(0);
			const expected: Submitted[] = [];
			for (const [id, rate] of [
				["recraft-v4.1-pro", "42"],
				["recraft-v4.1-flash", "1.4"],
				["recraft-v4.1", "7"],
			]) {
				await model.selectOption(`poyo:${id}`);
				await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
				await expect(palette).toHaveValue("");
				await expect(background).toHaveValue("");
				await expect(review).not.toContainText("Colors are preferences");
				await palette.fill(" #FFCc33 , #001122, #ffcc33 ");
				await background.fill("#A0B1c2");
				await expect(review).toContainText("#ffcc33,#001122,#ffcc33");
				await expect(review).toContainText("#a0b1c2");
				await expect(review).toContainText("Colors are preferences");
				await expect(review).toContainText("Standard (recraft-v4.1) is verified offline");
				await expect(review).toContainText(`Estimated ${rate} Poyo.ai credits`);
				await submit();
				expected.push({
					model: id,
					input: {
						prompt,
						size: "1:1",
						colors: [
							{ r: 255, g: 204, b: 51 },
							{ r: 0, g: 17, b: 34 },
							{ r: 255, g: 204, b: 51 },
						],
						background_color: { r: 160, g: 177, b: 194 },
					},
				});
				expect(submitted).toEqual(expected);
				await page.getByRole("link", { name: "Run again", exact: true }).click();
				await expect(model).toHaveValue(`poyo:${id}`);
				await expect(palette).toHaveValue("#ffcc33,#001122,#ffcc33");
				await expect(background).toHaveValue("#a0b1c2");
				await expect(open).toBeVisible();
			}
			reject = false;
			await submit();
			expect(submitted).toEqual([...expected, expected.at(-1)]);
			const saved = page.getByRole("link", { name: "Open saved image", exact: true });
			await expect(saved).toBeVisible({ timeout: 20000 });
			const href = await saved.getAttribute("href");
			if (!href) throw new Error("Missing saved image");
			await restartOffline();
			await page.goto(origin + href);
			await expect(page.getByText("WebP · ")).toBeVisible();
			const media = await ownerRequest(page).get(`${origin}${href}/media`);
			expect(media.headers()["content-type"]).toBe("image/webp");
			expect(await media.body()).toEqual(pixels);
		},
		(path) => {
			if (path === "/poyo/submit" && reject)
				return Response.json({ code: 400, error: { type: "validation_error" } }, { status: 400 });
			if (path === "/media/image")
				return new Response(new Uint8Array(pixels), { headers: { "content-type": "image/webp" } });
		},
	);
});
