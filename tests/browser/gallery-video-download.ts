import { readFile } from "node:fs/promises";
import { expect, type Page, type Request } from "@playwright/test";

/** An offline video's play symbol must need neither the original nor an image preview. */
export async function checkVideoDownload(
	page: Page,
	origin: string,
	galleryPath: string,
	bytes: Uint8Array,
) {
	const paths: string[] = [];
	const record = (request: Request) => {
		const path = new URL(request.url()).pathname;
		if (path === `${galleryPath}/media` || path === `${galleryPath}/thumbnail`) paths.push(path);
	};
	const short = galleryPath.split("/").at(-1)?.slice(0, 8);
	page.on("request", record);
	await page.goto(`${origin}/gallery`);
	const video = page.getByRole("link", { name: new RegExp(`^Video ${short}`) });
	await expect(video).toHaveAttribute("href", galleryPath);
	expect(paths).toEqual([]);
	const download = page.waitForEvent("download");
	await page.getByRole("link", { name: `Download video ${short}` }).press("Enter");
	expect(await readFile(await (await download).path())).toEqual(Buffer.from(bytes));
	expect(paths).toEqual([`${galleryPath}/media`]);
	page.off("request", record);
}
