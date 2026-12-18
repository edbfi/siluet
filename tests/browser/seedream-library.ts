import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import { shortJobId } from "../../src/lib/shared/jobs/short-id";
import { exportImage, fileIdentity } from "./mixed-gallery";

export const oversized = "Original saved · Preview unavailable · File too large for preview";
type Identity = { size: number; sha256: string };

// Two equal-size PNGs can be swapped without changing the URL or dimensions.
async function checkView(image: Locator, index: number, thumbnail: boolean) {
	const pixel = await image.evaluate(async (img: HTMLImageElement) => {
		await img.decode();
		const canvas = document.createElement("canvas");
		canvas.width = canvas.height = 1;
		const context = canvas.getContext("2d");
		if (!context) throw new Error("Missing pixel reader.");
		context.drawImage(img, 0, 0, 1, 1, 0, 0, 1, 1);
		return Array.from(context.getImageData(0, 0, 1, 1).data);
	});
	const expected = index === 0 ? [66, 99, 136, 255] : [136, 164, 187, 255];
	// Allow small color shifts from lossy WebP compression on the grid.
	for (const [channel, value] of expected.entries())
		expect(Math.abs(pixel[channel] - value)).toBeLessThanOrEqual(thumbnail ? 5 : 0);
}

export async function checkLibrary(page: Page, origin: string, ids: string[], captures: boolean) {
	await page.goto(`${origin}/jobs`);
	for (const [i, id] of ids.entries()) {
		await expect(page.locator(`#job-${id}-library`)).toHaveText(
			captures && i === 1 ? oversized : "Saved",
			{ timeout: 60_000 },
		);
	}
	await page.goto("about:blank");
	const reads: string[] = [];
	const record = (request: { url(): string }) => {
		const path = new URL(request.url()).pathname;
		if (path.endsWith("/media") || path.endsWith("/thumbnail")) reads.push(path);
	};
	page.on("request", record);
	await page.goto(`${origin}/gallery`);
	const verified = captures ? ids.slice(0, 1) : ids;
	for (const [i, id] of verified.entries()) {
		const tile = page.locator(`a[href="/gallery/${id}"] img`);
		await expect(tile).toHaveAttribute("src", /^blob:/, { timeout: 30_000 });
		await checkView(tile, i, true);
		expect(reads).toContain(`/gallery/${id}/thumbnail`);
	}
	if (captures) await expect(page.locator(`a[href^="/gallery/${ids[1]}"]`)).toHaveCount(0);
	expect(reads.filter((path) => path.endsWith("/media"))).toEqual([]);
	page.off("request", record);
}

export async function verifiedImage(
	page: Page,
	origin: string,
	directory: string,
	id: string,
	index: number,
	source: Identity,
) {
	const url = `${origin}/gallery/${id}`;
	const read = page.waitForResponse((response) => response.url() === `${url}/media`);
	await page.goto(url);
	expect((await read).headers()["x-siluet-length"]).toBe(String(source.size));
	const image = page.getByRole("img", { name: `Saved image from job ${shortJobId(id)}` });
	await expect
		.poll(() => image.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]), {
			timeout: 30_000,
		})
		.toEqual([2048, 2048]);
	await checkView(image, index, false);
	const [file] = await Promise.all([
		page.waitForEvent("download"),
		page.getByRole("link", { name: "Download image", exact: true }).press("Enter"),
	]);
	expect(await fileIdentity(await file.path())).toEqual(source);
	expect(await exportImage(page, directory, id)).toEqual(source);
}

export async function exportUnchecked(
	page: Page,
	origin: string,
	directory: string,
	id: string,
	source: Identity,
	status = oversized,
) {
	await page.goto(`${origin}/jobs/${id}`);
	const row = page.locator(`#job-${id}`);
	const files = row.getByRole("list", { name: "Original files" });
	await expect(files).toContainText(status);
	await expect(row).toContainText("may be unsafe");
	await expect(row.locator("img,video,a[href*='/original/'],a[href*='/gallery/']")).toHaveCount(0);
	await files.getByRole("button", { name: "Export on this machine" }).click();
	await expect(files).toContainText("Exported to", { timeout: 30_000 });
	const folder = join(directory, "exports");
	const names = (await readdir(folder)).filter((name) =>
		name.startsWith(`siluet-original-${shortJobId(id)}-1-`),
	);
	expect(names).toHaveLength(1);
	expect(names[0]).toMatch(/\.bin$/);
	await expect(files).toContainText(names[0]);
	expect(await fileIdentity(join(folder, names[0]))).toEqual(source);
}
