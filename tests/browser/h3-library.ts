import { basename, dirname, join } from "node:path";
import { expect, type Page, type Response } from "@playwright/test";
import { shortJobId } from "../../src/lib/shared/jobs/short-id";
import type { h3Transfer } from "./h3-transfers";
import { fileIdentity } from "./mixed-gallery";
import { ownerRequest } from "./owner-session";
import { loadSavedVideo, playAfterSeek, playsH264 } from "./saved-video-playback";
import { checkLibrary, oversized } from "./seedream-library";

export async function h3Library(
	page: Page,
	origin: string,
	images: string[],
	videos: string[],
	marked: boolean,
) {
	await page.goto(`${origin}/jobs`);
	for (const [i, id] of videos.entries()) {
		await expect(page.locator(`#job-${id}-library`)).toHaveText(
			marked && i === 1 ? oversized : "Saved",
			{ timeout: 60_000 },
		);
	}
	await checkLibrary(page, origin, images, true);
	for (const [i, id] of videos.entries()) {
		const link = page.locator(`a[href="/gallery/${id}"]`);
		if (marked && i === 1) await expect(link).toHaveCount(0);
		else await expect(link.getByText("▶")).toBeVisible();
	}
}

export async function verifiedH3(
	page: Page,
	origin: string,
	directory: string,
	id: string,
	item: Pick<ReturnType<typeof h3Transfer>, "identity" | "first" | "last">,
) {
	const path = `/gallery/${id}`;
	const url = origin + path;
	await page.goto(url);
	const client = ownerRequest(page);
	const source = item.identity();
	const media = `${url}/media`;
	expect((await page.request.get(media, { headers: { range: "bytes=0-31" } })).status()).toBe(401);
	for (const [start, expected] of [
		[0, item.first],
		[source.size - 32, item.last],
	] as const) {
		const range = `${start}-${start + 31}`;
		const response = await client.get(media, { headers: { range: `bytes=${range}` } });
		expect(response.status()).toBe(206);
		expect(response.headers()["content-range"]).toBe(`bytes ${range}/${source.size}`);
		expect(await response.body()).toEqual(expected);
	}
	const [copy] = await Promise.all([
		page.waitForResponse((r) => r.url() === `${url}/export` && r.request().method() === "POST"),
		page.getByRole("button", { name: "Export on this machine" }).click(),
	]);
	expect(copy.status()).toBe(200);
	const { path: output } = await copy.json();
	expect(dirname(output)).toBe(join(directory, "exports"));
	expect(basename(output)).toMatch(
		new RegExp(`^siluet-video-${shortJobId(id)}-[a-f0-9-]{36}\\.mp4$`),
	);
	await expect(page.getByText(`Exported to ${output}`, { exact: true })).toBeVisible();
	expect(await fileIdentity(output)).toEqual(source);
	const [download] = await Promise.all([
		page.waitForEvent("download"),
		page.getByRole("link", { name: "Download video", exact: true }).press("Enter"),
	]);
	expect(await fileIdentity(await download.path())).toEqual(source);
	const poster = `${url}/poster`;
	const writes: number[] = [];
	const ranges: string[] = [];
	const watch = (r: Response) => {
		if (r.url() === poster && r.request().method() === "POST") writes.push(r.status());
		if (r.url() === media && r.status() === 206) ranges.push(r.request().headers().range);
	};
	page.on("response", watch);
	try {
		const player = await loadSavedVideo(page);
		await expect(player).toHaveAttribute("src", `${path}/playback`);
		if (!(await playsH264(player))) {
			await expect(
				page.getByText("This browser can't play this video.", { exact: false }),
			).toBeVisible();
			return "explicit refusal";
		}
		await expect
			.poll(() => player.evaluate((video: HTMLVideoElement) => video.readyState))
			.toBeGreaterThan(0);
		await player.evaluate((video: HTMLVideoElement) => {
			video.muted = true;
		});
		await playAfterSeek(player, 0.5);
		expect(ranges.some((range) => /^bytes=\d+-\d+$/.test(range))).toBe(true);
		await expect.poll(() => writes, { timeout: 15_000 }).toEqual([204]);
		const result = await client.get(poster);
		expect(result.status()).toBe(200);
		expect(result.headers()["content-type"]).toBe("image/webp");
		await page.goto(`${origin}/gallery`);
		await expect(page.locator(`a[href="${path}"] img`)).toHaveAttribute("src", /^blob:/);
		return "frame presented";
	} finally {
		page.off("response", watch);
	}
}
