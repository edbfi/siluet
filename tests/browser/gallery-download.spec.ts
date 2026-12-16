import { readdir, readFile, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { providerStore } from "../../src/lib/server/db/provider-store";
import { openRuntimeInstallation } from "../../src/lib/server/db/runtime-installation";
import { saveIntentStore } from "../../src/lib/server/db/save-intent";
import { galleryStorage } from "../../src/lib/server/services/gallery/storage";
import { verifyImage } from "../../src/lib/server/services/gallery/verify-image";
import { jobResponses } from "../fixtures/job-responses";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { editedPng } from "../fixtures/reference-edit";
import { referencePng } from "../fixtures/reference-image";
import { startStudio } from "./built-studio";
import { queueLegacySeedream } from "./legacy-seedream";
import { claimOwner, ownerRequest } from "./owner-session";
import { test } from "./studio-test";

type Studio = Awaited<ReturnType<typeof startStudio>>;

async function claimWithPoyo(page: Page, server: Studio) {
	const origin = server.origin.origin;
	await expect.poll(server.token).not.toBe("");
	await claimOwner(page, server, crypto.randomUUID());
	const saved = await ownerRequest(page).post(`${origin}/settings/providers/poyo?/connect`, {
		headers: { origin, accept: "text/html" },
		form: { provider: "poyo", key: providerFixtureKeys.poyo },
	});
	expect(saved.ok()).toBe(true);
}

async function download(page: Page, link: ReturnType<Page["getByRole"]>) {
	const [file] = await Promise.all([page.waitForEvent("download"), link.press("Enter")]);
	const path = await file.path();
	return { name: file.suggestedFilename(), bytes: await readFile(path) };
}

test("Gallery tiles and the viewer download the original image, and Jobs downloads it again", async ({
	page,
	browser,
	browserName,
}) => {
	test.setTimeout(90_000);
	page.setDefaultTimeout(12_000);
	const dir = await createOwnerDirectory();
	const fixtures = startProviderFixtures(jobResponses());
	let server: Studio | undefined;
	try {
		server = await startStudio(dir, "0", false, fixtures.env);
		await claimWithPoyo(page, server);
		const origin = server.origin.origin;
		const jobId = await queueLegacySeedream(page, origin, "A lantern on a quiet pier.");
		const short = jobId.slice(0, 8);
		const name = `siluet-image-${short}.png`;
		const media = () => fixtures.requests.filter((row) => row.path === "/media/image").length;

		// Saved without a click.
		await page.goto(`${origin}/jobs`);
		const article = page.getByRole("article");
		const library = article.locator("[data-library]");
		await expect(library).toHaveText("Saved", { timeout: 20_000 });
		await expect(page.getByRole("region", { name: "Activity" }).getByRole("log")).toHaveAttribute(
			"aria-live",
			"polite",
		);
		expect(media()).toBe(1);

		// Every available tile and the viewer download the authenticated copy under the short job id.
		// Held reads show the link pending; a second press joins the first download.
		const held: (() => void)[] = [];
		const mediaRoute = (url: URL) => url.pathname === `/gallery/${jobId}/media`;
		const previewPath = `/gallery/${jobId}/thumbnail`;
		const thumbnail = (url: URL) => url.pathname === previewPath;
		await page.goto("about:blank");
		await page.route(mediaRoute, async (route) => {
			const response = await route.fetch();
			await new Promise<void>((release) => held.push(release));
			await route.fulfill({ response });
		});
		const [response] = await Promise.all([
			page.waitForResponse((response) => thumbnail(new URL(response.url()))),
			page.goto(`${origin}/gallery`),
		]);
		const tileDownload = page.getByRole("link", { name: `Download image ${short}` });
		await expect(tileDownload).toHaveAttribute("download", name);
		const status = page.getByRole("listitem").getByRole("status");
		await expect(status).toBeEmpty();
		// The small tile never supplies the original, even for this one-pixel image.
		expect(response.status()).toBe(200);
		expect(response.headers()).toMatchObject({
			"content-type": "image/webp",
			"cache-control": "private, no-store",
		});
		expect(await sharp(await response.body()).metadata()).toMatchObject({
			format: "webp",
			width: 1,
			height: 1,
		});
		expect(held).toHaveLength(0);
		const saved = download(page, tileDownload);
		await expect(tileDownload).toHaveAttribute("aria-busy", "true");
		await expect(status).toHaveText("Preparing download…");
		await expect.poll(() => held.length).toBe(1);
		await tileDownload.press("Enter");
		await expect(tileDownload).toHaveAttribute("aria-busy", "true");
		for (const release of held) release();
		expect(await saved).toEqual({ name, bytes: referencePng });
		await expect(tileDownload).not.toHaveAttribute("aria-busy");
		await expect(status).toBeEmpty();
		await page.unroute(mediaRoute);
		// The second press sent nothing: the saved file's round trip has outlasted any request it made.
		expect(held).toHaveLength(1);
		// A file the studio no longer has says so, with nothing to retry.
		await page.route(thumbnail, (route) => route.fulfill({ status: 404 }));
		await page.route(mediaRoute, (route) => route.fulfill({ status: 404 }));
		await page.goto(`${origin}/gallery`);
		await expect(page.getByText("File unavailable")).toBeVisible();
		await tileDownload.press("Enter");
		const failed = page.getByRole("alert");
		await expect(failed).toHaveText("This file is no longer available.");
		await expect(tileDownload).not.toHaveAttribute("aria-busy");
		await expect(page.getByRole("link", { name: /^Retry/ })).toHaveCount(0);
		await page.unroute(mediaRoute);
		await page.unroute(thumbnail);
		// Preview failures must never trigger an original read or hide the viewer and Download.
		await page.route(thumbnail, (route) => route.fulfill({ status: 422 }));
		const originals: string[] = [];
		await page.route(mediaRoute, (route) => {
			originals.push(route.request().url());
			return route.abort();
		});
		await page.goto(`${origin}/gallery`);
		await expect(page.getByText("Preview unavailable")).toBeVisible();
		await expect(page.getByRole("link", { name: new RegExp(`Image ${short}`) })).toHaveAttribute(
			"href",
			`/gallery/${jobId}`,
		);
		expect(originals).toEqual([]);
		// A failed original read turns the link itself into Retry without losing focus.
		await tileDownload.press("Enter");
		await expect(failed).toHaveText("The download could not start.");
		expect(originals).toHaveLength(1);
		const retry = page.getByRole("link", { name: `Retry download image ${short}` });
		await expect(retry).toBeFocused();
		await expect(retry).not.toHaveAttribute("aria-busy");
		await page.unroute(mediaRoute);
		expect(await download(page, retry)).toEqual({ name, bytes: referencePng });
		await expect(tileDownload).toBeFocused();
		await expect(failed).toHaveCount(0);
		const attachment = await ownerRequest(page).get(`${origin}/gallery/${jobId}/media?download=1`);
		expect(attachment.headers()["content-disposition"]).toBe(`attachment; filename="${name}"`);
		// The saved image is a sandboxed document that no page can frame.
		const inline = await ownerRequest(page).get(`${origin}/gallery/${jobId}/media`);
		expect(inline.headers()).toMatchObject({
			"content-type": "image/png",
			"cross-origin-resource-policy": "same-origin",
			"x-frame-options": "DENY",
			"x-content-type-options": "nosniff",
			"referrer-policy": "same-origin",
			"content-security-policy":
				"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox",
		});
		// Opened on its own, a media link carries no bearer and gets nothing.
		await page.unroute(thumbnail);
		const privatePreview = await page.goto(origin + previewPath);
		expect(privatePreview?.status()).toBe(401);
		expect(privatePreview?.headers()["cache-control"]).toBe("private, no-store");
		const direct = await page.goto(`${origin}/gallery/${jobId}/media`);
		expect(direct?.status()).toBe(401);
		expect(direct?.headers()["cache-control"]).toBe("private, no-store");
		await page.goto(`${origin}/gallery`);
		// Chromium supplies a real writable file handle. Replace only the interactive
		// picker so the browser can exercise streaming without opening a native dialog.
		if (browserName === "chromium") {
			await page.evaluate(() => {
				Object.defineProperty(window, "showSaveFilePicker", {
					value: async ({ suggestedName }: { suggestedName: string }) =>
						(await navigator.storage.getDirectory()).getFileHandle(suggestedName, { create: true }),
				});
			});
		}
		await page.getByRole("link", { name: new RegExp(`Image ${short}`) }).press("Enter");
		// Exact, so it cannot match the outgoing tile's "Download image <id>" mid-navigation.
		const viewerDownload = page.getByRole("link", { name: "Download image", exact: true });
		expect(await download(page, viewerDownload)).toEqual({ name, bytes: referencePng });

		if (browserName === "chromium") {
			await page.getByRole("button", { name: "Download to chosen file" }).click();
			await expect(page.getByText(`Saved ${name}.`, { exact: true })).toBeVisible();
			const bytes = await page.evaluate(async (name) => {
				const dir = await navigator.storage.getDirectory();
				const file = await (await dir.getFileHandle(name)).getFile();
				const data = Array.from(new Uint8Array(await file.arrayBuffer()));
				await dir.removeEntry(name);
				return data;
			}, name);
			expect(Buffer.from(bytes)).toEqual(referencePng);
		}
		const host = `${origin}/gallery/${jobId}/export`;
		const saving = page.waitForResponse(host);
		await page.getByRole("button", { name: "Export on this machine" }).press("Enter");
		const { path } = await (await saving).json();
		await expect(page.getByText(`Exported to ${path}`, { exact: true })).toBeVisible();
		await expect(page.getByText(/Remove leaves exported copies alone/)).toBeVisible();

		// Signed-out and foreign-origin requests cannot download or re-arm anything.
		const other = await browser.newContext();
		try {
			expect((await other.request.post(host, { headers: { origin } })).status()).toBe(401);
			expect(
				(
					await ownerRequest(page).post(host, { headers: { origin: "http://127.0.0.1:9" } })
				).status(),
			).toBe(403);
			expect(
				(
					await other.request.post(`${origin}/jobs?/download`, {
						headers: { origin },
						form: { id: jobId },
					})
				).status(),
			).toBe(401);
			expect(
				(
					await other.request.get(`${origin}/gallery/${jobId}/media?download=1`, {
						maxRedirects: 0,
					})
				).status(),
			).toBe(401);
		} finally {
			await other.close();
		}
		expect(
			(
				await ownerRequest(page).post(`${origin}/jobs?/download`, {
					headers: { origin: "http://127.0.0.1:9" },
					form: { id: jobId },
				})
			).status(),
		).toBe(403);
		expect(
			(
				await ownerRequest(page).get(`${origin}/gallery/${jobId}/media?download=1`, {
					headers: { origin: "http://127.0.0.1:9" },
				})
			).status(),
		).toBe(403);

		// Scroll a completed thumbnail away. Reusing the retained bytes needs only a
		// revision check, and a removal from another tab invalidates those same bytes.
		const grid = await page.context().newPage();
		await grid.goto(`${origin}/gallery`);
		const cover = grid.locator("li img").first();
		const hide = async () => {
			await cover.evaluate((node) => (node.style.transform = "translateY(200vh)"));
			await expect(cover).not.toHaveAttribute("src", /.+/);
		};
		const reveal = async () => {
			const seen = grid.waitForResponse((r) => thumbnail(new URL(r.url())));
			await cover.evaluate((node) => (node.style.transform = ""));
			return (await seen).status();
		};
		await expect(cover).toHaveAttribute("src", /^blob:/);
		await cover.evaluate((img: HTMLImageElement) => img.decode());
		await hide();
		expect(await reveal()).toBe(204);
		await expect(cover).toHaveAttribute("src", /^blob:/);
		await cover.evaluate((img: HTMLImageElement) => img.decode());
		await hide();
		// A missing file shows as unavailable with no tile download until Download again.
		const [file] = (await readdir(dir)).filter((entry) => entry.startsWith("gallery-"));
		await rm(join(dir, file));
		expect(await reveal()).toBe(404);
		await expect(grid.getByText("File unavailable")).toBeVisible();
		await page.goto(`${origin}/gallery`);
		await expect(page.getByText("File unavailable")).toBeVisible();
		await expect(page.getByRole("link", { name: /^Download/ })).toHaveCount(0);
		await page.goto(`${origin}/jobs`);
		await expect(library).toHaveText("File missing from Gallery");
		const again = article.getByRole("button", { name: "Download again" });
		await again.focus();
		await again.press("Enter");
		await expect(again).toHaveCount(0);
		await expect(library).toBeFocused();
		await expect(library).toHaveText("Saved", { timeout: 20_000 });
		expect(media()).toBe(2);

		await grid.reload();
		await expect(cover).toHaveAttribute("src", /^blob:/);
		await cover.evaluate((img: HTMLImageElement) => img.decode());
		await hide();
		// Remove holds the item across restart until Download again.
		await page.goto(`${origin}/gallery/${jobId}/remove`);
		await page.getByRole("button", { name: /remove/i }).press("Enter");
		await expect(page).toHaveURL(`${origin}/gallery`);
		expect(await reveal()).toBe(404);
		await expect(grid.getByText("File unavailable")).toBeVisible();
		await grid.close();
		const port = server.origin.port;
		await server.stop();
		server = undefined;
		server = await startStudio(dir, port, false, fixtures.env);
		const before = fixtures.requests.length;
		await page.goto(`${origin}/jobs`);
		await expect(library).toHaveText("Removed from Gallery");
		expect(await readFile(path)).toEqual(referencePng);
		await page.waitForTimeout(1_000);
		expect(fixtures.requests.length).toBe(before);
		await article.getByRole("button", { name: "Download again" }).press("Enter");
		await expect(library).toHaveText("Saved", { timeout: 20_000 });
		expect(media()).toBe(3);
		await page.goto(`${origin}/gallery`);
		expect(
			await download(page, page.getByRole("link", { name: `Download image ${short}` })),
		).toEqual({ name, bytes: referencePng });
		expect(fixtures.requests.filter((row) => row.path.endsWith("/submit"))).toHaveLength(1);
	} finally {
		await server?.stop();
		fixtures.stop();
		await rm(dir, { recursive: true, force: true });
	}
});

// The UUIDv7 timestamps are three seconds apart. These are completed fixture jobs only.
const adjacent = [
	{ id: "019b1f4e-8c00-7ae4-8dc6-7dc63a249de1", bytes: referencePng },
	{ id: "019b1f4e-97b8-79d7-b5b9-7abfca6b7542", bytes: editedPng },
];

async function saveAdjacentImages(directory: string) {
	const db = await openRuntimeInstallation(directory);
	try {
		const providers = providerStore(db);
		await providers.save("poyo", providerFixtureKeys.poyo, Date.now(), true, 0);
		for (const { id, bytes } of adjacent) {
			const created = Number.parseInt(id.slice(0, 13).replace("-", ""), 16);
			await db.use((tx) =>
				tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,save_due)
					VALUES(${id},${id},'poyo',1,'{"status":"unknown","reason":"missing-feed"}','completed','seedream-5.5',${created},${created})`),
			);
			const token = crypto.randomUUID();
			expect(await saveIntentStore(db).claim(id, token, Date.now())).toBeTruthy();
			expect(await galleryStorage(db).publish(id, token, bytes, await verifyImage(bytes))).toBe(
				"saved",
			);
		}
		await providers.remove("poyo");
	} finally {
		await db.close();
	}
}

test("Jobs and Gallery distinguish adjacent jobs with the same timestamp prefix", async ({
	page,
}) => {
	const directory = await createOwnerDirectory();
	let studio: Studio | undefined;
	try {
		await saveAdjacentImages(directory);
		studio = await startStudio(directory);
		await claimOwner(page, studio, crypto.randomUUID());
		const { origin } = studio.origin;
		await page.goto(`${origin}/jobs`);
		for (const { id } of adjacent) {
			await expect(page.getByRole("article", { name: new RegExp(id.slice(-8)) })).toHaveAttribute(
				"id",
				`job-${id}`,
			);
			const result = page.getByRole("link", { name: `View saved result ${id.slice(-8)}` });
			await expect(result).toHaveAttribute("href", `/gallery/${id}`);
		}

		await page.goto(`${origin}/gallery`);
		for (const { id, bytes } of adjacent) {
			const short = id.slice(-8);
			const path = `/gallery/${id}`;
			const link = page.getByRole("link", { name: `Download image ${short}`, exact: true });
			await expect(link).toHaveAttribute("href", `${path}/media?download=1`);
			expect(await download(page, link)).toEqual({ name: `siluet-image-${short}.png`, bytes });
			await page.getByRole("link", { name: new RegExp(`Image ${short}`) }).click();
			await expect(page).toHaveURL(origin + path);
			await expect(page.getByRole("heading", { name: `Image ${short}` })).toBeVisible();
			await expect(page.getByRole("img", { name: `Saved image from job ${short}` })).toBeVisible();

			const exporting = page.waitForResponse(`${origin}${path}/export`);
			await page.getByRole("button", { name: "Export on this machine" }).click();
			const { path: copy } = await (await exporting).json();
			expect(basename(copy)).toMatch(new RegExp(`^siluet-image-${short}-.*\\.png$`));
			await expect(page.getByText(`Exported to ${copy}`, { exact: true })).toBeVisible();
			expect(await readFile(copy)).toEqual(bytes);
			await page.getByRole("link", { name: "Back to Gallery" }).click();
		}

		const [removed, kept] = adjacent;
		await page.goto(`${origin}/jobs`);
		await page.getByRole("link", { name: `View saved result ${removed.id.slice(-8)}` }).click();
		await page.getByRole("link", { name: "Remove from Gallery" }).click();
		await expect(page).toHaveURL(`${origin}/gallery/${removed.id}/remove`);
		await expect(page.getByText(`Image ${removed.id.slice(-8)}`, { exact: true })).toBeVisible();
		await page.getByRole("button", { name: "Remove from Gallery" }).click();
		await expect(page).toHaveURL(`${origin}/gallery`);
		await expect(page.getByRole("list", { name: "Saved media" }).getByRole("listitem")).toHaveCount(
			1,
		);
		const remaining = page.getByRole("link", { name: `Download image ${kept.id.slice(-8)}` });
		expect((await download(page, remaining)).bytes).toEqual(kept.bytes);
		await page.goto(`${origin}/jobs`);
		await expect(page.locator(`#job-${removed.id} [data-library]`)).toHaveText(
			"Removed from Gallery",
		);
		await expect(page.locator(`#job-${kept.id} [data-library]`)).toHaveText("Saved");
	} finally {
		await studio?.stop();
		await rm(directory, { recursive: true, force: true });
	}
});
