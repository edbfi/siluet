import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { expect, type Page, type Response } from "@playwright/test";
import sharp from "sharp";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { startProviderFixtures } from "../fixtures/provider-connections";
import { h264Aac } from "../fixtures/video/mp4-boxes";
import { startStudio } from "./built-studio";
import { claimOwner, ownerRequest } from "./owner-session";
import { savedClip } from "./saved-clip";
import { loadSavedVideo, playsH264 } from "./saved-video-playback";
import { test } from "./studio-test";

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

async function exportVideo(page: Page, dir: string, path: string) {
	const [response] = await Promise.all([
		page.waitForResponse(
			(r) => new URL(r.url()).pathname === `${path}/export` && r.request().method() === "POST",
		),
		page.getByRole("button", { name: "Export on this machine" }).click(),
	]);
	expect(response.status()).toBe(200);
	const { path: copy } = await response.json();
	expect(dirname(copy)).toBe(join(dir, "exports"));
	expect(basename(copy)).toMatch(
		new RegExp(`^siluet-video-${basename(path).slice(0, 8)}-[a-f0-9-]{36}\\.mp4$`),
	);
	await expect(page.getByText(`Exported to ${copy}`, { exact: true })).toBeVisible();
	expect(sha256(await readFile(copy))).toBe(sha256(h264Aac()));
	return copy;
}

test("viewing a saved video captures one stable private poster without seeking the player", async ({
	page,
	browserName,
}) => {
	test.setTimeout(60_000);
	const dir = await createOwnerDirectory();
	const fixture = startProviderFixtures();
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		const path = await savedClip(dir);
		server = await startStudio(dir, "0", false, fixture.env);
		const { origin, port } = server.origin;
		await claimOwner(page, server, crypto.randomUUID());
		const endpoint = `${origin}${path}/poster`;
		const gridReads: string[] = [];
		const windows: string[] = [];
		let writes = 0;
		page.on("request", (r) => {
			if (r.url() === endpoint && r.method() === "POST") writes++;
			if (r.url() === `${origin}${path}/media`) windows.push(r.headers().range ?? "whole");
			if (
				new URL(page.url()).pathname === "/gallery" &&
				/\/(media|playback)$/.test(new URL(r.url()).pathname)
			)
				gridReads.push(r.url());
		});
		await page.goto(`${origin}/gallery`);
		const card = page
			.getByRole("list", { name: "Saved media" })
			.getByRole("link", { name: /^Video / });
		await expect(card.getByText("▶")).toBeVisible();
		await expect(card.locator("img")).toHaveCount(0);
		expect(writes).toBe(0);
		expect((await page.request.get(endpoint)).status()).toBe(401);
		const client = ownerRequest(page);
		expect((await client.get(endpoint)).status()).toBe(404);
		let posted: Response | undefined;
		page.on("response", (r) => {
			if (r.url() === endpoint && r.request().method() === "POST") posted = r;
		});
		// Simulate a blank first sample. The next frame is drawn from the separate decoder.
		await page.evaluate((simulateNoWebp) => {
			if (simulateNoWebp) {
				const encode = HTMLCanvasElement.prototype.toBlob;
				HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
					return encode.call(this, callback, type === "image/webp" ? "image/png" : type, quality);
				};
			}
			const original = CanvasRenderingContext2D.prototype.drawImage;
			const samples: {
				muted: boolean;
				separate: boolean;
				fraction: number;
				sameSource: boolean;
			}[] = [];
			Object.assign(window, { posterSamples: samples });
			CanvasRenderingContext2D.prototype.drawImage = function (
				this: CanvasRenderingContext2D,
				...args: Parameters<typeof original>
			) {
				const source = args[0];
				if (source instanceof HTMLVideoElement) {
					samples.push({
						muted: source.muted,
						sameSource:
							source.currentSrc ===
							document.querySelector<HTMLVideoElement>('video[aria-label="Saved video playback"]')
								?.currentSrc,
						separate: source.inert && !source.controls && getComputedStyle(source).opacity === "0",
						fraction: source.currentTime / source.duration,
					});
					if (samples.length === 1) return;
				}
				return original.apply(this, args);
			} as typeof original;
		}, browserName === "chromium");
		await card.click();
		// Exporting a saved clip does not start either decoder or read any original into the tab.
		await expect(page.getByRole("link", { name: "Download video", exact: true })).toBeVisible();
		await exportVideo(page, dir, path);
		expect(windows).toEqual([]);
		expect(writes).toBe(0);
		await expect(page.locator("video")).toHaveCount(0);
		if (browserName === "chromium") {
			// A browser may freeze a page with the canvas callback still outstanding.
			await page.evaluate(() => {
				const encode = HTMLCanvasElement.prototype.toBlob;
				HTMLCanvasElement.prototype.toBlob = () => {
					HTMLCanvasElement.prototype.toBlob = encode;
					document.documentElement.dataset.encoding = "held";
				};
			});
			const initial = await loadSavedVideo(page);
			await initial.evaluate(async (video: HTMLVideoElement) => {
				video.muted = true;
				await video.play();
			});
			await expect(page.locator("html")).toHaveAttribute("data-encoding", "held");
			await page.evaluate(() => {
				dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
				dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
				Reflect.get(window, "posterSamples").length = 0;
			});
			await expect(page.locator("video")).toHaveCount(0);
			expect(writes).toBe(0);
		}
		const player = await loadSavedVideo(page);
		await expect(player).toBeVisible();
		await expect(player).toHaveAttribute("src", `${path}/playback`);
		if (!(await playsH264(player))) {
			await expect(
				page.getByText("This browser can't play this video.", { exact: false }),
			).toBeVisible();
			await expect(page.getByRole("link", { name: "Download video", exact: true })).toBeVisible();
			expect(writes).toBe(0);
			expect((await client.get(endpoint)).status()).toBe(404);
			expect(await (await client.get(`${origin + path}/media?download=1`)).body()).toEqual(
				h264Aac(),
			);
			await exportVideo(page, dir, path);
			expect(fixture.requests).toEqual([]);
			return;
		}
		await expect
			.poll(() => player.evaluate((video: HTMLVideoElement) => video.readyState))
			.toBeGreaterThan(0);
		await player.evaluate(async (video: HTMLVideoElement) => {
			video.addEventListener("seeking", () => (video.dataset.seek = "yes"));
			video.muted = true;
			await video.play();
		});
		await expect.poll(() => posted?.status(), { timeout: 12_000 }).toBe(204);
		if (!posted) throw new Error("Missing poster response");
		const response = posted;
		const samples = await page.evaluate(
			() =>
				(
					window as unknown as {
						posterSamples: {
							muted: boolean;
							separate: boolean;
							fraction: number;
							sameSource: boolean;
						}[];
					}
				).posterSamples,
		);
		// Both decoders use the owning tab's range bridge. Neither needs a whole-file read.
		expect(windows.length).toBeGreaterThan(0);
		expect(windows).not.toContain("whole");
		expect(samples).toHaveLength(2);
		for (const sample of samples) {
			expect(sample).toMatchObject({
				muted: true,
				separate: true,
				sameSource: true,
			});
			expect(sample.fraction).toBeGreaterThanOrEqual(0.2);
			expect(sample.fraction).toBeLessThanOrEqual(0.8);
		}
		expect(Math.abs(samples[1].fraction - samples[0].fraction)).toBeCloseTo(0.08);
		await expect(player).not.toHaveAttribute("data-seek", "yes");
		const headers = response.request().headers();
		expect(samples[0].fraction).toBeCloseTo(
			0.2 + (0.6 * Number.parseInt(headers["x-siluet-revision"].slice(0, 8), 16)) / 0xffffffff,
		);

		expect(headers["content-type"]).toMatch(/^image\/(jpeg|webp)$/);
		if (browserName === "chromium") expect(headers["content-type"]).toBe("image/jpeg");
		const poster = await client.get(endpoint);
		expect(poster.status()).toBe(200);
		expect(poster.headers()).toMatchObject({
			"cache-control": "private, no-store",
			"content-type": "image/webp",
		});
		const data = await poster.body();
		expect(data.byteLength).toBeLessThanOrEqual(256 * 1024);
		const { format, width, height } = await sharp(data).metadata();
		expect(format).toBe("webp");
		expect(width * 3).toBe(height * 4);
		expect(width).toBeLessThanOrEqual(640);
		const { channels } = await sharp(data).stats();
		expect(channels.slice(0, 3).some((c) => c.max - c.min > 12)).toBe(true);
		console.log(
			"Gallery poster",
			JSON.stringify({
				samples,
				uploaded: headers["content-type"],
				width,
				height,
				bytes: data.length,
			}),
		);
		const upload = {
			origin,
			"content-type": "image/webp",
			"x-siluet-revision": headers["x-siluet-revision"],
		};
		expect(
			(
				await client.post(endpoint, { data, headers: { ...upload, origin: "http://127.0.0.1:9" } })
			).status(),
		).toBe(403);
		expect((await client.post(endpoint, { data, headers: upload })).status()).toBe(409);
		expect((await page.request.post(endpoint, { data, headers: upload })).status()).toBe(401);
		expect(
			(
				await client.post(endpoint, { data: Buffer.alloc(512 * 1024 + 1), headers: upload })
			).status(),
		).toBe(413);
		await page.goto("about:blank");
		await server.stop();
		server = await startStudio(dir, port, false, fixture.env);
		await page.goto(`${origin}/jobs`);
		const job = page.getByRole("link", { name: /^View saved result / });
		await expect(job.getByText("▶")).toBeVisible();
		await expect(job.locator("img")).toHaveAttribute("src", /^blob:/);
		await page.goto(`${origin}/gallery`);
		await expect(card.getByText("▶")).toBeVisible();
		await expect(card.locator("img")).toHaveAttribute("src", /^blob:/);
		await expect
			.poll(() => card.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth))
			.toBe(width);
		const preview = await card.locator("img").boundingBox();
		const symbol = await card.getByText("▶").boundingBox();
		if (!preview || !symbol) throw new Error("Missing poster or play symbol");
		expect(Math.abs(preview.x + preview.width / 2 - symbol.x - symbol.width / 2)).toBeLessThan(2);
		expect(Math.abs(preview.y + preview.height / 2 - symbol.y - symbol.height / 2)).toBeLessThan(2);
		expect(await (await ownerRequest(page).get(endpoint)).body()).toEqual(data);
		expect(gridReads).toEqual([]);
		await card.click();
		await loadSavedVideo(page);
		await expect
			.poll(() => player.evaluate((video: HTMLVideoElement) => video.readyState))
			.toBeGreaterThan(0);
		await player.evaluate(async (video: HTMLVideoElement) => {
			video.muted = true;
			await video.play();
		});
		await expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.ended)).toBe(true);
		expect(writes).toBe(1);
		const copy = await exportVideo(page, dir, path);
		await page.getByRole("link", { name: "Remove from Gallery" }).click();
		await page.getByRole("button", { name: "Remove from Gallery" }).click();
		await expect(page).toHaveURL(`${origin}/gallery`);
		expect(sha256(await readFile(copy))).toBe(sha256(h264Aac()));
		expect((await ownerRequest(page).get(endpoint)).status()).toBe(404);
		expect((await ownerRequest(page).post(endpoint, { data, headers: upload })).status()).toBe(409);
		expect(fixture.requests).toEqual([]);
	} finally {
		await server?.stop();
		await fixture.stop();
		await rm(dir, { recursive: true, force: true });
	}
});
