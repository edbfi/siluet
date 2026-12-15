// S9's Kling Image 4.0 series in the built app (multi-output image sets spec): a series from public
// references at its 8K start, and one from a local reference 1 whose shape sets the ratio (G15).
// Both quote unknown under the series rate rule, queue with consent, save in order on the 8K
// profile, and reopen and download each original after a restart with fixture traffic off.
import { readFile, rm } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import sharp from "sharp";
import {
	klingSeriesAck,
	klingSeriesBody,
	klingSeriesFiles,
	klingSeriesPaths,
	klingSeriesPngs,
	klingSeriesPrompt,
	klingSeriesReferences,
	klingSeriesStart,
	klingSeriesStatus,
	klingSeriesTask,
} from "../../src/lib/server/providers/poyo/kling-series.fixture";
import { d4Acknowledgement } from "../../src/lib/shared/media-catalog/filtering";
import { bundledPricingHome } from "../fixtures/derived-pricing";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

const hosted = "https://files.poyo.ai/kling-series-upload.png?sig=hosted-sentinel";

/** A studio with the series fixtures; `delivered` panels finish, each served once per path. */
async function withSeriesStudio(
	page: Page,
	delivered: number,
	run: (context: {
		origin: string;
		posts: unknown[];
		uploads: File[];
		pngs: Buffer[];
		reopen: () => Promise<void>;
		traffic: () => number;
	}) => Promise<void>,
) {
	const directory = await createOwnerDirectory();
	const cacheHome = await bundledPricingHome();
	const pngs = await klingSeriesPngs();
	const posts: unknown[] = [];
	const uploads: File[] = [];
	let offline = false;
	const provider = startProviderFixtures(async (request, path) => {
		if (offline) return new Response(null, { status: 503 });
		if (path === "/poyo/upload" && request.method === "POST") {
			const file = (await request.formData()).get("file");
			if (!(file instanceof File)) return new Response(null, { status: 400 });
			uploads.push(file);
			return Response.json({
				code: 200,
				success: true,
				data: {
					file_id: "kling-series-upload",
					file_url: hosted,
					mime_type: file.type,
					file_size: file.size,
					expires_at: "2099-01-01T00:00:00",
				},
			});
		}
		if (path === "/poyo/submit" && request.method === "POST") {
			posts.push(await request.json());
			return klingSeriesAck();
		}
		if (path === `/poyo/status/${klingSeriesTask}`)
			return klingSeriesStatus(klingSeriesFiles.slice(0, delivered));
		const position = klingSeriesPaths.indexOf(path);
		if (position !== -1)
			return request.headers.has("authorization") || request.headers.has("cookie")
				? new Response(null, { status: 403 })
				: new Response(new Uint8Array(pngs[position]), {
						headers: {
							"content-type": "image/png",
							"content-length": String(pngs[position].length),
						},
					});
		return null;
	});
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	const env = { ...provider.env, XDG_CACHE_HOME: cacheHome };
	try {
		studio = await startStudio(directory, "0", false, env);
		const { origin, port } = studio.origin;
		await claimOwner(page, studio, crypto.randomUUID());
		await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
		await page.goto(`${origin}/image`);
		await page.setViewportSize({ width: 360, height: 760 });
		await page.getByLabel("Model", { exact: true }).selectOption("poyo:kling-4.0-image");
		await page.getByLabel("Operation", { exact: true }).selectOption("sequential-image-set");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(klingSeriesPrompt);
		await run({
			origin,
			posts,
			uploads,
			pngs,
			async reopen() {
				await studio?.stop();
				studio = undefined;
				offline = true;
				studio = await startStudio(directory, port, false, env);
				ownerRequest(page).reset();
			},
			traffic: () => provider.requests.length,
		});
	} finally {
		await studio?.stop();
		await provider.stop();
		await rm(cacheHome, { recursive: true, force: true });
		await rm(directory, { recursive: true, force: true });
	}
}

/** Review, accept the unknown price and the closed-absent acknowledgement, then Queue. */
async function queueWithConsent(page: Page, links = false) {
	await page.getByRole("button", { name: "Review request" }).click();
	await expect(page.getByText("Image series", { exact: true })).toBeVisible();
	if (links) {
		// Linked references carry the link requirement and the page's limits, which Siluet never checks.
		await expect(
			page.getByText("Keep any image links reachable by Poyo.ai", { exact: false }),
		).toBeVisible();
		await expect(page.locator("[data-studio-reference-file-limit]").first()).toHaveText(
			"Poyo.ai reference limits are up to 30 MB per image, at least 300 pixels per side, and a long-to-short side ratio up to 2.5:1.",
		);
	}
	await expect(
		page.getByText(
			"Poyo.ai publishes the series rate for 2K without references, so any other request has an unknown price.",
		),
	).toBeVisible();
	// An unknown quote assumes no delivery.
	await expect(page.getByText(/The estimate assumes/)).toHaveCount(0);
	const queue = page.getByRole("button", { name: "Queue 1 request" });
	await page.getByLabel(d4Acknowledgement("both"), { exact: true }).check();
	await expect(queue).toBeDisabled();
	await page.getByRole("checkbox", { name: "I accept the unknown cost of this request." }).check();
	await queue.click();
	await viewQueuedJob(page);
	const saved = page.getByRole("link", { name: "Open saved images" });
	await expect(saved).toBeVisible({ timeout: 30_000 });
	const path = await saved.getAttribute("href");
	if (!path) throw new Error("Missing Gallery link.");
	return path;
}

/** After the restart, the series lists its panels in order and serves each original privately. */
async function reopenSeries(page: Page, origin: string, path: string, panels: Buffer[]) {
	await page.goto(`${origin}/gallery`);
	await expect(page.getByText(`${panels.length} images`, { exact: true })).toBeVisible();
	await page.getByRole("link", { name: /Image series/ }).click();
	const positions = page.getByRole("list", { name: "Panels in this series" });
	await expect(positions.getByRole("listitem")).toHaveText(
		panels.map((_, index) => `Panel ${index + 1}`),
	);
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
	const media = `${origin}${path}/media`;
	for (const [index, bytes] of panels.entries()) {
		const position = index + 1;
		const member = `${media}/${position}`;
		expect((await page.request.get(member)).status()).toBe(401);
		const response = await ownerRequest(page).get(`${member}?download=1`);
		expect(response.headers()["cache-control"]).toBe("private, no-store");
		expect(response.headers()["content-type"]).toBe("image/png");
		expect(await response.body()).toEqual(bytes);
		const selection = positions.getByRole("link", { name: `Panel ${position}`, exact: true });
		// The first panel is already open. Selecting it again can reset focus during Enter.
		if (position > 1) await selection.click();
		await expect(selection).toHaveAttribute("aria-current", "page");
		await expect(page.getByRole("img", { name: `Saved panel ${position}` })).toHaveJSProperty(
			"naturalWidth",
			96,
		);
		const link = page.getByRole("link", { name: `Download panel ${position}` });
		const [file] = await Promise.all([page.waitForEvent("download"), link.press("Enter")]);
		expect(file.suggestedFilename()).toMatch(new RegExp(`panel-${position}\\.png$`));
		expect(await readFile(await file.path())).toEqual(bytes);
	}
	expect((await ownerRequest(page).get(`${media}/${panels.length + 1}`)).status()).toBe(404);
}

test("Kling series: three panels from two reference URLs at 8K quote unknown, save in order and reopen offline", async ({
	page,
}) => {
	test.setTimeout(90_000);
	await withSeriesStudio(page, 3, async ({ origin, posts, uploads, pngs, reopen, traffic }) => {
		// A new series starts at 8K 1:1 and two panels (G16, S9).
		await expect(page.getByLabel("Resolution", { exact: true })).toHaveValue("8K");
		await expect(page.getByLabel("Size", { exact: true })).toHaveValue("1:1");
		const count = page.getByRole("spinbutton", { name: "Images", exact: true });
		await expect(count).toHaveValue("2");
		await count.fill("11");
		await count.blur();
		await expect(count).toHaveValue("10");
		await count.fill("3");
		await count.blur();
		await expect(count).toHaveValue("3");
		// A prompt-only series describes a new image; with references it describes an edit.
		const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
		await expect(prompt).toHaveAttribute(
			"placeholder",
			"Describe the subject, setting, and light.",
		);
		const references = klingSeriesReferences.slice(0, 2);
		for (const [index, url] of references.entries()) {
			await page.getByText("Use a URL", { exact: true }).nth(index).press("Enter");
			const field = page.getByRole("textbox", {
				name: `HTTP or HTTPS URL for reference image ${index + 1}`,
			});
			await field.fill(url);
			await field.press("Enter");
		}
		await expect(prompt).toHaveAttribute(
			"placeholder",
			"Describe what should change and what should stay the same.",
		);
		const path = await queueWithConsent(page, true);
		await expect(page).toHaveURL(/\/jobs/);
		expect(posts).toEqual([klingSeriesBody(3, klingSeriesStart, references)]);
		expect(uploads).toEqual([]);
		await reopen();
		const before = traffic();
		await reopenSeries(page, origin, path, pngs.slice(0, 3));
		expect(traffic()).toBe(before);
	});
});

test("Kling series: a local reference 1 sets the ratio at 2K, uploads once and the pair saves", async ({
	page,
}) => {
	test.setTimeout(90_000);
	await withSeriesStudio(page, 2, async ({ origin, posts, uploads, pngs, reopen, traffic }) => {
		const size = page.getByLabel("Size", { exact: true });
		const resolution = page.getByLabel("Resolution", { exact: true });
		const file = page.getByLabel("Reference image 1", { exact: true });
		const buffer = await sharp({
			create: { width: 3000, height: 2000, channels: 3, background: { r: 90, g: 110, b: 140 } },
		})
			.jpeg({ quality: 80 })
			.toBuffer();
		await file.setInputFiles({ name: "keeper.jpg", mimeType: "image/jpeg", buffer });
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./, { timeout: 20_000 });
		// The composer previews the series' reference, not its sample image.
		await page
			.getByRole("button", { name: "Preview reference image 1", exact: true })
			.press("Enter");
		await expect(page.getByRole("img", { name: "Reference image 1", exact: true })).toBeVisible();
		// 8K is documented at 1:1 only, so matching is skipped there, as on the edit.
		await expect(size).toHaveValue("1:1");
		await resolution.selectOption("2K");
		await expect(size).toHaveValue("3:2");
		await expect(page.locator("[data-option-status]")).toContainText(
			"Size 3:2, the closest this model offers to reference 1 (3000 × 2000).",
		);
		const path = await queueWithConsent(page);
		expect(uploads).toHaveLength(1);
		expect(posts).toEqual([klingSeriesBody(2, { resolution: "2K", size: "3:2" }, [hosted])]);
		await reopen();
		const before = traffic();
		await reopenSeries(page, origin, path, pngs.slice(0, 2));
		expect(traffic()).toBe(before);
	});
});

async function link(page: Page, group: string, index: number, url: string) {
	const field = page.getByRole("group", { name: group, exact: true });
	await field.getByText("Use a URL", { exact: true }).nth(index).press("Enter");
	const input = field.getByRole("textbox", { name: /HTTP or HTTPS/ }).last();
	await input.fill(url);
	await input.press("Enter");
}

test("Kling keeps a later element's preview when removing a view from a full element", async ({
	page,
}) => {
	await withSeriesStudio(page, 2, async () => {
		await page.getByLabel("Operation", { exact: true }).selectOption("reference-image-edit");
		const add = page.getByRole("button", { name: "Add element", exact: true });
		await link(page, "Reference images", 0, klingSeriesReferences[0]);
		await add.press("Enter");
		for (let i = 0; i < 4; i++) await link(page, "@Element1", i, klingSeriesReferences[i + 1]);
		await add.press("Enter");
		const buffer = await sharp({
			create: { width: 640, height: 320, channels: 3, background: "#357" },
		})
			.png()
			.toBuffer();
		const name = "@Element2 frontal view";
		await page
			.getByLabel(name, { exact: true })
			.setInputFiles({ name: "front.png", mimeType: "image/png", buffer });
		await link(page, "@Element2", 1, klingSeriesReferences[5]);
		await page.getByRole("button", { name: "Preview @element2 frontal view" }).press("Enter");
		const preview = page.getByRole("img", { name, exact: true });
		await expect(preview).toBeVisible();
		await page.getByRole("button", { name: "Remove @element1 angle 1" }).press("Enter");
		await expect(preview).toBeVisible();
	});
});

for (const mixed of [false, true])
	test(`Kling elements with ${mixed ? "mixed files" : "public links"} save once and reopen offline`, async ({
		page,
	}) => {
		test.setTimeout(90000);
		await withSeriesStudio(page, 2, async ({ origin, posts, uploads, pngs, reopen, traffic }) => {
			const add = page.getByRole("button", { name: "Add element", exact: true });
			await expect(add).toHaveCount(0);
			await page.getByLabel("Operation", { exact: true }).selectOption("reference-image-edit");
			const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
			await prompt.fill("Show @Element1 in @Image1");
			const [base, front, side] = klingSeriesReferences;
			await link(page, "Reference images", 0, base);
			await add.press("Enter");
			await link(page, "@Element1", 0, side);
			if (!mixed) {
				await add.press("Enter");
				await page.getByRole("button", { name: "Move element 2 up" }).press("Enter");
				await expect(page.getByText(/@Element1 needs a frontal view/).first()).toBeVisible();
				await page.getByRole("button", { name: "Remove element 1" }).press("Enter");
			}

			if (mixed) {
				const buffer = await sharp({
					create: { width: 640, height: 320, channels: 3, background: "#357" },
				})
					.png()
					.toBuffer();
				await page
					.getByLabel("@Element1 angle 1", { exact: true })
					.setInputFiles({ name: "angle.png", mimeType: "image/png", buffer });
				await expect(page.getByText(/Preparing the attached file/)).toHaveCount(0);
			} else await link(page, "@Element1", 1, front);
			await page.getByRole("button", { name: /Move up @element1 angle 1/i }).press("Enter");
			await expect(prompt).toHaveValue("Show @Element1 in @Image1");
			await expect(page.getByLabel("Size", { exact: true })).toHaveValue("1:1");
			await page.getByRole("spinbutton", { name: "Images", exact: true }).fill("2");
			await page.getByRole("button", { name: "Review request" }).click();
			await expect(page.getByText("Estimated 66 Poyo.ai credits per request")).toBeVisible();
			await page.getByLabel(d4Acknowledgement("both"), { exact: true }).check();
			await page.getByRole("button", { name: "Queue 1 request" }).click();
			await viewQueuedJob(page);
			const saved = page.getByRole("link", { name: "Open saved images" });
			await expect(saved).toBeVisible({ timeout: 30000 });
			const path = await saved.getAttribute("href");
			expect(uploads).toHaveLength(Number(mixed));
			expect(posts).toEqual([
				{
					model: "kling-4.0-image",
					input: {
						prompt: "Show @Element1 in @Image1",
						size: "1:1",
						resolution: "8K",
						n: 2,
						enable_sequential: false,
						image_urls: [base],
						kling_elements: [{ element_input_urls: [mixed ? hosted : front, side] }],
					},
				},
			]);
			const job = page.url();
			await reopen();
			const before = traffic();
			await page.goto(job);
			await expect(page.getByText(/@Element1 frontal view/).first()).toBeVisible();
			const response = await ownerRequest(page).get(`${origin}${path}/media/1?download=1`);
			expect(await response.body()).toEqual(pngs[0]);
			expect(traffic()).toBe(before);
		});
	});
