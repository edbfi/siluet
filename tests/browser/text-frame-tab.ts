import { expect, type Page } from "@playwright/test";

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
export async function pauseGalleryReads(page: Page, ranged: string, skippedImage: string) {
	await page.addInitScript(
		({ ranged, skippedImage, rangeLength }) => {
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
			let skipped = false;
			browser.fetch = async (input, init) => {
				const url = new URL(input instanceof Request ? input.url : String(input), location.href);
				const id = /^\/gallery\/([^/]+)\/media$/.exec(url.pathname)?.[1];
				if (!id || url.origin !== location.origin) return fetchMedia(input, init);
				// For the download-share run, the selected image is available for download
				// after its initial tile read ends. The other image remains a shown read.
				if (!skipped && id === skippedImage && location.search === "?share") {
					skipped = true;
					return new Response(null, { status: 404 });
				}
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
		{ ranged, skippedImage, rangeLength: 16 * MiB },
	);
}

export async function verifyGalleryTab(
	page: Page,
	origin: string,
	images: readonly string[],
	videos: readonly string[],
	videoLabel: "video" | "original" = "video",
) {
	const [imageA, imageB] = images;
	const [full, ranged, next, fourth] = videos;
	await page.setViewportSize({ width: 1560, height: 1400 });
	await page.clock.install();
	await pauseGalleryReads(page, ranged, imageA);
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
	await pull(imageA, 257);
	await pull(imageB, 257);
	await link("video", full).click();
	await pull(full, 64);
	await link("video", ranged).click();
	await pull(ranged, 16);
	expect(((await reads("pulling")) as Read[]).reduce((sum, read) => sum + read.bytes, 0)).toBe(
		594 * MiB,
	);
	await link("video", next).click();
	await expect(link("video", next)).toHaveAttribute("aria-busy", "true");
	expect(await reads("headers")).not.toContainEqual(found(next, 64));
	await finish(full);
	await expect.poll(() => reads("headers")).toContainEqual(found(next, 64));
	// The finished full download still pins its 64 MiB. The fifth reader cannot pull.
	expect(await reads("pulling")).not.toContainEqual(found(next, 64));
	await release(imageA, true);
	await expect.poll(() => reads("cancelled")).toContain(imageA);
	await pull(next, 64);
	await release(imageB, true);
	await release(ranged, true);
	await release(next, true);
	await expect(link("video", next)).not.toHaveAttribute("aria-busy", "true");

	await page.goto(`${origin}/gallery?share`);
	await expect(page.getByText("File unavailable")).toHaveCount(1);
	await pull(imageB, 257);
	await link("video", ranged).click();
	await pull(ranged, 16);
	await link("image", imageA).click();
	await pull(imageA, 257);
	await link("video", full).click();
	await pull(full, 64);
	await link("video", fourth).click();
	await expect(link("video", fourth)).toHaveAttribute("aria-busy", "true");
	await finish(ranged);
	expect(await reads("headers")).not.toContainEqual(found(fourth, 64));
	await release(full, true);
	await pull(fourth, 64);
	// Cancel the other two downloads to open the video viewer and verify URL cleanup on leave.
	await release(imageA, true);
	await release(fourth, true);
	await release(imageB, true);
	if (videoLabel === "original") {
		// Exercise the real read even on a host without HEVC. Leave while
		// the body is paused, before playback capability affects the result.
		await page.evaluate(() => {
			HTMLMediaElement.prototype.canPlayType = () => "probably";
		});
	}
	await page.getByRole("link", { name: new RegExp(`^Video ${full.slice(0, 8)}`) }).click();
	await expect(page.getByLabel("Saved video playback")).toBeVisible();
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
	const playback = page.getByLabel("Saved video playback");
	await expect(playback).toHaveAttribute("src", /^blob:/);
	const url = await playback.getAttribute("src");
	await page.getByRole("link", { name: "Gallery", exact: true }).first().click();
	await expect.poll(() => reads("revoked")).toContain(url);
}
