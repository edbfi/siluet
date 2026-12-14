import { expect, type Page } from "@playwright/test";
import { loadSavedVideo } from "./saved-video-playback";

type Read = { id: string; bytes: number };
type Readers = {
	headers: Read[];
	pulling: Read[];
	cancelled: string[];
	revoked: string[];
	release: (id: string, cancel?: boolean) => void;
};
type TestWindow = Window & { galleryReaders: Readers };
const MiB = 1024 * 1024;

/** Gate the browser's pulls from authenticated, real Gallery responses. */
async function pauseGalleryReads(page: Page, ranged: string) {
	await page.addInitScript(
		({ ranged, rangeLength }) => {
			// Exercise the bounded fallback player, including the full 64 MiB reservation.
			Object.defineProperty(navigator, "serviceWorker", { value: undefined });
			const readers = new Map<string, (cancel: boolean) => void>();
			const state: Readers = {
				headers: [],
				pulling: [],
				cancelled: [],
				revoked: [],
				release: (id, cancel = false) => readers.get(id)?.(cancel),
			};
			const browser: Window = window;
			Object.assign(browser, { galleryReaders: state });
			const fetchMedia = window.fetch.bind(window);
			const revoke = URL.revokeObjectURL.bind(URL);
			URL.revokeObjectURL = (url) => {
				state.revoked.push(url);
				revoke(url);
			};
			browser.fetch = async (input, init) => {
				const url = new URL(input instanceof Request ? input.url : String(input), location.href);
				const id = /^\/gallery\/([^/]+)\/media$/.exec(url.pathname)?.[1];
				if (!id || url.origin !== location.origin) return fetchMedia(input, init);
				if (id === ranged) {
					const headers = new Headers(
						init?.headers ?? (input instanceof Request ? input.headers : undefined),
					);
					headers.set("range", `bytes=0-${rangeLength - 1}`);
					init = { ...init, headers };
				}
				const response = await fetchMedia(input, init);
				if (!response.ok || !response.body) return response;
				const entry = { id, bytes: Number(response.headers.get("x-siluet-length")) };
				state.headers.push(entry);
				const reader = response.body.getReader();
				const gate = Promise.withResolvers<boolean>();
				const stopped = () => gate.resolve(true);
				init?.signal?.addEventListener("abort", stopped, { once: true });
				readers.set(id, gate.resolve);
				const cancel = async () => {
					state.cancelled.push(id);
					gate.resolve(true);
					await reader.cancel().catch(() => {});
					init?.signal?.removeEventListener("abort", stopped);
				};
				let first = true;
				const body = new ReadableStream<Uint8Array>(
					{
						async pull(controller) {
							if (first) state.pulling.push(entry);
							first = false;
							if (await gate.promise) {
								await cancel();
								controller.error(new DOMException("Fixture cancelled", "AbortError"));
								return;
							}
							const { done, value } = await reader.read();
							if (done) {
								controller.close();
								init?.signal?.removeEventListener("abort", stopped);
							} else controller.enqueue(value);
						},
						cancel,
					},
					{ highWaterMark: 0 },
				);
				return new Response(body, { status: response.status, headers: response.headers });
			};
		},
		{ ranged, rangeLength: 16 * MiB },
	);
}

export async function verifyGalleryTab(
	page: Page,
	origin: string,
	images: readonly string[],
	videos: readonly string[],
	videoLabel: "video" | "original" = "video",
) {
	const [imageA] = images;
	const [full, ranged, fourth] = videos;
	await page.setViewportSize({ width: 1560, height: 1400 });
	await page.clock.install();
	await pauseGalleryReads(page, ranged);
	const reads = (key: "headers" | "pulling" | "cancelled" | "revoked") =>
		page.evaluate((key) => (window as unknown as TestWindow).galleryReaders[key], key);
	const release = (id: string, cancel = false) =>
		page.evaluate(
			([id, cancel]) => (window as unknown as TestWindow).galleryReaders.release(id, cancel),
			[id, cancel] as const,
		);
	const link = (kind: "video" | "image", id: string) =>
		page.getByRole("link", {
			name: `Download ${kind === "video" ? videoLabel : kind} ${id.slice(0, 8)}`,
		});
	const found = (id: string, bytes: number) => ({ id, bytes: bytes * MiB });
	const pull = (id: string, size: number) =>
		expect.poll(() => reads("pulling")).toContainEqual(found(id, size));
	const finish = async (id: string) => {
		const download = page.waitForEvent("download");
		await release(id);
		await (await download).path();
	};

	await page.goto(`${origin}/gallery`);
	await expect(page.locator("[data-read-cap]")).toHaveAttribute("data-read-cap", String(594 * MiB));
	await expect(
		page.getByRole("list", { name: "Saved media" }).locator('img[src^="blob:"]'),
	).toHaveCount(images.length, { timeout: 60_000 });
	expect(await reads("headers")).toEqual([]);
	await link("video", ranged).click();
	await pull(ranged, 16);
	await link("image", imageA).click();
	await pull(imageA, 257);
	await link("video", full).click();
	await pull(full, 64);
	// One full video, one range and one image fill the 337 MiB Download share.
	expect(((await reads("pulling")) as Read[]).reduce((sum, read) => sum + read.bytes, 0)).toBe(
		337 * MiB,
	);
	await link("video", fourth).click();
	await expect(link("video", fourth)).toHaveAttribute("aria-busy", "true");
	await finish(ranged);
	expect(await reads("headers")).not.toContainEqual(found(fourth, 64));
	await release(full, true);
	await pull(fourth, 64);
	// Cancel the other two downloads to open the video viewer and verify URL cleanup on leave.
	await release(imageA, true);
	await release(fourth, true);
	if (videoLabel === "original") {
		// Exercise the real read even on a host without HEVC. Leave while
		// the body is paused, before playback capability affects the result.
		await page.evaluate(() => {
			HTMLMediaElement.prototype.canPlayType = () => "probably";
		});
	}
	await page.getByRole("link", { name: new RegExp(`^Video ${full.slice(0, 8)}`) }).click();
	const playback = await loadSavedVideo(page);
	await expect(playback).toBeVisible();
	await expect
		.poll(async () => ((await reads("pulling")) as Read[]).filter(({ id }) => id === full).length)
		.toBe(2);
	if (videoLabel === "original") {
		const cancelled = (await reads("cancelled")).length;
		await page.getByRole("link", { name: "Gallery", exact: true }).first().click();
		await expect.poll(async () => (await reads("cancelled")).slice(cancelled)).toContain(full);
		return;
	}
	await release(full);
	await expect(playback).toHaveAttribute("src", /^blob:/);
	const url = await playback.getAttribute("src");
	await page.getByRole("link", { name: "Gallery", exact: true }).first().click();
	await expect.poll(() => reads("revoked")).toContain(url);
}
