import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import sharp from "sharp";
import { poyoLayerKey } from "../../src/lib/shared/gallery/positioned-layers";
import { bundledPricingHome } from "../fixtures/derived-pricing";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import {
	layerNameSentinel,
	layerTextSentinel,
	linkSentinel,
	positionedFixtures,
	positionedImages,
	sourceLink,
} from "../fixtures/positioned-layers";
import { providerFixtureKeys } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { removeFixtureKey, restrictToStudio } from "./gallery-capture-session";
import { claimOwner, connectProvider, ownerRequest, signInOwner } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

const build = process.env.SILUET_CAPTURE_FIXTURE_BUILD;
test.skip(!build, "Run prepare-capture-fixture-build.ts for the offline capture trial.");

async function queueLayer(page: Page, origin: string) {
	await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
	await page.goto(`${origin}/image`);
	await page.getByLabel("Model", { exact: true }).selectOption(`poyo:${poyoLayerKey.model}`);
	await page.getByText("Use a URL", { exact: true }).press("Enter");
	const field = page.getByRole("textbox", { name: /url|link/i });
	await field.fill(sourceLink);
	await field.press("Enter");
	await page.getByRole("spinbutton", { name: "Maximum images" }).fill("3");
	await page.getByRole("checkbox", { name: "Recognize text" }).check();
	const review = page.getByRole("region", { name: "Review request", exact: true });
	await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
	await expect(review).toContainText("At most 22.6 Poyo.ai credits per request");
	for (const detail of [
		"up to 3 PNG files",
		"1536 MiB",
		"512 MiB for each local export",
		"80 MiB",
		"individual files",
	])
		await expect(review).toContainText(detail);
	await expect(review).not.toContainText(linkSentinel);
	const receipt = page.waitForResponse(`${origin}/image/queue`);
	await review.getByRole("button", { name: "Queue 1 request" }).press("Enter");
	const response = await receipt;
	expect(response.ok()).toBe(true);
	const { jobId } = await response.json();
	await viewQueuedJob(page, jobId);
	const replay = await ownerRequest(page).post(response.url(), {
		headers: { origin },
		data: response.request().postDataJSON(),
	});
	expect(replay.ok()).toBe(true);
	expect(await replay.json()).toMatchObject({ jobId });
	return String(jobId);
}

for (const complete of [false, true]) {
	test(
		complete
			? "a complete layer capture reopens as one ordered composition without a key"
			: "an unsupported middle layer keeps all three files in Jobs only after a keyless restart",
		async ({ page }) => {
			test.setTimeout(65_000);
			const directory = await createOwnerDirectory();
			const password = crypto.randomUUID();
			const bytes = await positionedImages();
			// Status lists position 2 last. Its refusal must not lose position 3.
			if (!complete)
				bytes[1] = await sharp({
					create: { width: 16_385, height: 1, channels: 4, background: "#00000080" },
				})
					.png()
					.toBuffer();
			const provider = positionedFixtures(bytes, 3);
			const env = { ...provider.env, XDG_CACHE_HOME: await bundledPricingHome() };
			const start = () => startStudio(directory, "0", false, env, build);
			let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
			try {
				studio = await start();
				let { origin } = studio.origin;
				const reads: string[] = [];
				const outbound = await restrictToStudio(page, () => origin);
				await claimOwner(page, studio, password);
				const id = await queueLayer(page, origin);
				await expect.poll(() => provider.submissions.length).toBe(1);
				expect(provider.submissions).toEqual([
					{
						model: poyoLayerKey.model,
						input: {
							resolution: "2K",
							max_images: 3,
							output_format: "png",
							text_recognition: true,
							enable_safety_checker: false,
							image_urls: [sourceLink],
						},
					},
				]);
				expect(provider.uploads).toEqual([]);
				page.on("request", (request) => {
					const path = new URL(request.url()).pathname;
					if (
						request.method() === "GET" &&
						(path.includes("/original/") || path.startsWith(`/gallery/${id}`))
					)
						reads.push(path);
				});
				// Recover the actual claim before Save, then reopen once more without the key.
				await page.goto("about:blank");
				ownerRequest(page).reset();
				await studio.stop();
				expect(studio.diagnostics()).not.toContain(linkSentinel);
				studio = await start();
				origin = studio.origin.origin;
				await signInOwner(page, origin, password);
				await page.goto(`${origin}/jobs/${id}`);
				const row = page.locator(`#job-${id}`);
				const files = row.getByRole("list", { name: "Original files" });
				const labels = [
					"File 1 · Original saved · Verified",
					"File 2 · Original saved · Preview unavailable · Unsupported dimensions",
					"File 3 · Original saved · Verified",
				];
				if (complete)
					await expect(row.getByRole("link", { name: "Open saved image" })).toBeVisible({
						timeout: 15_000,
					});
				else await expect(files.locator("legend")).toHaveText(labels, { timeout: 15_000 });
				expect(provider.requests.filter((r) => r.path.startsWith("/poyo/status/"))).toHaveLength(1);
				expect(
					provider.requests
						.filter((r) => r.path.startsWith("/result/"))
						.map((r) => [r.path, r.key]),
				).toEqual([0, 1, 2].map((position) => [`/result/positioned/${position}.png`, null]));
				await removeFixtureKey(page, origin);
				await studio.stop();
				for (const marker of [
					linkSentinel,
					providerFixtureKeys.poyo,
					layerNameSentinel,
					layerTextSentinel,
				])
					expect(studio.diagnostics()).not.toContain(marker);
				const before = provider.requests.length;
				studio = await start();
				origin = studio.origin.origin;
				await signInOwner(page, origin, password);
				await page.goto(`${origin}/gallery`);
				const item = `${origin}/gallery/${id}`;
				if (complete) {
					await expect(page.getByRole("link", { name: /Image decomposition/ })).toHaveCount(1);
					await page.getByRole("link", { name: /Image decomposition/ }).click();
					const list = page.getByRole("list", { name: "Layers in stack order" });
					await expect(list.getByRole("link")).toHaveText([
						"Base image",
						"Layer 1",
						layerNameSentinel,
					]);
					await list.getByRole("link", { name: layerNameSentinel }).click();
					await page.getByText("Recognized text", { exact: true }).click();
					await expect(page.getByText(layerTextSentinel, { exact: true })).toBeVisible();
					for (const [index, expected] of bytes.entries()) {
						const response = await ownerRequest(page).get(`${item}/media/${index + 1}`);
						expect(response.status()).toBe(200);
						expect(await response.body()).toEqual(expected);
					}
					await page.getByRole("link", { name: "Remove from Gallery" }).click();
					await page.getByRole("button", { name: "Remove from Gallery" }).click();
					await expect(page.getByText(/No saved media yet/)).toBeVisible();
				} else {
					await expect(page.getByText(/No saved media yet/)).toBeVisible();
					await page.goto(`${origin}/jobs/${id}`);
					await expect(files.locator("legend")).toHaveText(labels);
					await expect(row).toContainText("Individual files only");
					await expect(row).toContainText("may be unsafe");
					await expect(
						row.locator("img,video,a[href*='/original/'],a[href*='/gallery/']"),
					).toHaveCount(0);
					const document = await page.content();
					for (const marker of [layerNameSentinel, layerTextSentinel, linkSentinel])
						expect(document).not.toContain(marker);
					for (const position of [1, 2, 3]) {
						expect((await ownerRequest(page).get(`${item}/media/${position}`)).status()).toBe(404);
						const group = files.getByRole("group", { name: new RegExp(`^File ${position} `) });
						await group.getByRole("button", { name: "Export on this machine" }).click();
						await expect(group).toContainText("Exported to");
					}
					expect(reads).toEqual([]);
					await row.getByText("Remove all originals", { exact: true }).click();
					await row.getByRole("button", { name: "Remove all files for this job" }).click();
					await expect(row).toContainText("Removed all originals");
					await expect(files).toHaveCount(0);
					const copies = join(directory, "exports");
					const names = (await readdir(copies)).sort();
					expect(names).toHaveLength(3);
					for (const [index, name] of names.entries()) {
						expect(name).toMatch(
							new RegExp(`^siluet-original-${id.slice(0, 8)}-${index + 1}-[a-f0-9-]{36}\\.bin$`),
						);
						expect(await readFile(join(copies, name))).toEqual(bytes[index]);
					}
				}
				expect(
					(await readdir(directory)).filter((name) =>
						/^(original-|gallery-layer-|capture-)/.test(name),
					),
				).toEqual([]);
				await page.goto("about:blank");
				await studio.stop();
				for (const marker of [
					linkSentinel,
					providerFixtureKeys.poyo,
					layerNameSentinel,
					layerTextSentinel,
				])
					expect(studio.diagnostics()).not.toContain(marker);
				studio = undefined;
				expect(provider.requests).toHaveLength(before);
				expect(provider.submissions).toHaveLength(1);
				expect(provider.requests.some((r) => r.path === "/unexpected")).toBe(false);
				expect(outbound).toEqual([]);
			} finally {
				await studio?.stop();
				await provider.stop();
				await rm(env.XDG_CACHE_HOME, { force: true, recursive: true });
				await rm(directory, { force: true, recursive: true });
			}
		},
	);
}
