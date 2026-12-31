import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { addFile, withStorage } from "./first-studio";
import { enterStudio, openFile, test, tileName } from "./studio-test";

test("Gallery needs nothing but the studio, shows a job's files and removes one", async ({
	page,
	studio,
}) => {
	const elsewhere: string[] = [];
	await page.context().route(/.*/, (route) => {
		const { origin, protocol } = new URL(route.request().url());
		if (origin === studio.origin || protocol === "blob:") return route.fallback();
		elsewhere.push(origin);
		return route.abort("internetdisconnected");
	});
	await openFile(page, studio, "Tide study.webp");
	const dialog = page.getByRole("dialog");
	const shown = dialog.getByAltText("Tide study.webp");
	await expect
		.poll(() => shown.evaluate((image: HTMLImageElement) => image.naturalWidth))
		.toBeGreaterThan(0);
	await expect(dialog.getByText("2 files from this job")).toBeVisible();

	await page.keyboard.press("ArrowRight");
	const player = dialog.getByLabel("Tide loop.webm", { exact: true });
	await expect
		.poll(() => player.evaluate((video: HTMLVideoElement) => video.readyState))
		.toBeGreaterThanOrEqual(1);
	await dialog.getByRole("button", { name: "Older file" }).click();
	await expect(dialog.getByText("The browser cannot show this file.")).toBeVisible();
	const [download] = await Promise.all([
		page.waitForEvent("download"),
		dialog.getByRole("button", { name: "Download Tide lines.svg" }).click(),
	]);
	expect(download.suggestedFilename()).toBe("Tide lines.svg");

	await dialog.getByRole("button", { name: "Remove", exact: true }).click();
	const question = page.getByRole("alertdialog");
	await expect(question.getByText("This cannot be undone.")).toBeVisible();
	await question.getByRole("button", { name: "Cancel" }).click();
	await expect(dialog).toBeVisible();
	await dialog.getByRole("button", { name: "Remove", exact: true }).click();
	await question.getByRole("button", { name: "Remove" }).click();
	await expect(dialog.getByLabel("Tide loop.webm", { exact: true })).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await expect(page.getByRole("button", { name: tileName("Tide lines.svg") })).toHaveCount(0);
	await page.reload();
	await expect(page.getByRole("button", { name: /^Open Tide/ })).toHaveCount(2);
	expect(elsewhere).toEqual([]);
});

test("two selected files download as one ZIP, by keyboard and pointer", async ({
	page,
	studio,
}) => {
	await page.goto(`${studio.origin}/gallery`);
	await page.getByRole("button", { name: "Select", exact: true }).click();
	const bar = page.getByRole("region", { name: "Selected files" });
	await expect(bar.getByRole("button", { name: "Select all" })).toBeFocused();
	const tile = (name: string) =>
		page.getByRole("button", { name: new RegExp(`^Select (.+, )?${RegExp.escape(name)}$`) });
	const [picture, video] = [tile("Tide study.webp"), tile("Tide loop.webm")];
	await page.keyboard.press("Enter");
	await expect(bar.getByText(/^3 files, 5\.\d MB$/)).toBeVisible();
	await page.keyboard.press("Enter");
	await expect(picture).toHaveAttribute("aria-pressed", "false");
	await picture.focus();
	await page.keyboard.press("Space");
	await video.click();
	await expect(bar.getByText(/^2 files, /)).toBeVisible();
	const sent = page.waitForRequest((request) => request.url().endsWith("/download"));
	const [download] = await Promise.all([
		page.waitForEvent("download"),
		bar.getByRole("button", { name: "Download" }).click(),
	]);
	expect(download.suggestedFilename()).toMatch(/^Siluet \d{4}-\d\d-\d\d\.zip$/);
	expect((await sent).url()).toBe(`${studio.origin}/download`);
	const zip = await readFile(await download.path());
	const names = ["Tide study.webp", "Tide loop.webm"];
	for (const [n, path] of ["tide-study.webp", "tide-loop.webm"].entries()) {
		// Stored as it is, right behind its name.
		const start = zip.indexOf(names[n] ?? "") + (names[n]?.length ?? 0);
		const file = await readFile(`tests/fixtures/${path}`);
		expect(zip.subarray(start, start + file.length).equals(file)).toBe(true);
	}
	expect(zip.includes("Tide lines.svg")).toBe(false);
	await expect(bar).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Select", exact: true })).toBeFocused();

	await page.keyboard.press("Enter");
	await expect(bar).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(bar).toHaveCount(0);
	await expect(page.getByRole("button", { name: tileName("Tide loop.webm") })).toBeVisible();
});

test("a file that cannot be read is named and left out of the selection", async ({
	page,
	studio,
	folder,
}) => {
	await page.goto(`${studio.origin}/gallery`);
	await page.getByRole("button", { name: "Select", exact: true }).click();
	const bar = page.getByRole("region", { name: "Selected files" });
	await rm(join(folder, "data", "gallery", "tide.webp"));
	await bar.getByRole("button", { name: "Select all" }).click();
	await bar.getByRole("button", { name: "Download" }).click();
	await expect(bar.getByRole("alert")).toHaveText(
		"Nothing was downloaded. This file cannot be read: Tide study.webp. The other files are still selected.",
	);
	await expect(bar.getByText(/^2 files, /)).toBeVisible();
	await page.getByRole("button", { name: /^Select .*Tide loop/ }).click();
	await expect(bar.getByText(/^1 file, /)).toBeVisible();
	await expect(bar.getByRole("alert")).toHaveCount(0);
	await page.getByRole("button", { name: /^Select .*Tide loop/ }).click();
	await expect(bar.getByText(/^2 files, /)).toBeVisible();
	await expect(bar.getByRole("alert")).toHaveCount(0);

	await page.keyboard.press("Escape");
	await page.getByRole("button", { name: tileName("Tide study.webp") }).click();
	const dialog = page.getByRole("dialog");
	// By keyboard, since a click gives a button no focus in Safari.
	await dialog.getByRole("button", { name: "Download Tide study.webp" }).press("Enter");
	await expect(dialog.getByRole("alert")).toHaveText(
		"Nothing was downloaded. This file cannot be read: Tide study.webp.",
	);
	await page.keyboard.press("ArrowRight");
	await expect(dialog.getByRole("button", { name: "Download Tide loop.webm" })).toBeFocused();
	await expect(dialog.getByRole("alert")).toHaveCount(0);

	const statuses = await page.evaluate(() =>
		Promise.all(
			[[], Array.from({ length: 201 }, (_, n) => `${n}`)].map(async (ids) => {
				const body = JSON.stringify({ ids });
				return (await fetch("/media/code", { method: "POST", body })).status;
			}),
		),
	);
	expect(statuses).toEqual([400, 413]);
});

test("a download that is cancelled while its files are checked never starts @routes", async ({
	page,
	studio,
}) => {
	await page.goto(`${studio.origin}/gallery`);
	const select = page.getByRole("button", { name: "Select", exact: true });
	const bar = page.getByRole("region", { name: "Selected files" });
	const answer = Promise.withResolvers<void>();
	await page.route("**/media/code", async (route) => {
		await answer.promise;
		await route.fallback().catch(() => {});
	});
	const downloads: string[] = [];
	page.on("request", (request) => {
		if (request.url().endsWith("/download")) downloads.push(request.url());
	});
	for (const cancel of [
		() => page.keyboard.press("Escape"),
		() => bar.getByRole("button", { name: "Cancel" }).click(),
		() => page.getByRole("link", { name: "Jobs", exact: true }).click(),
	]) {
		await select.click();
		await bar.getByRole("button", { name: "Select all" }).click();
		await bar.getByRole("button", { name: "Download" }).click();
		await expect(bar.getByRole("status")).toHaveText("Checking files…");
		const tile = page.getByRole("button", { name: /^Select .*Tide study/ });
		await tile.click({ force: true });
		await expect(tile).toHaveAttribute("aria-pressed", "true");
		const [stopped] = await Promise.all([page.waitForEvent("requestfailed"), cancel()]);
		expect(stopped.url()).toBe(`${studio.origin}/media/code`);
		await expect(bar).toHaveCount(0);
	}
	answer.resolve();
	await expect(page.getByRole("heading", { level: 1, name: "Jobs" })).toBeVisible();
	await page.waitForTimeout(300);
	expect(downloads).toEqual([]);
});

test("a video opens even if its preview appears during the press", async ({ page, studio }) => {
	await page.addInitScript(() => {
		const { toBlob } = HTMLCanvasElement.prototype;
		const { promise, resolve } = Promise.withResolvers<void>();
		HTMLCanvasElement.prototype.toBlob = function (...args) {
			void promise.then(() => toBlob.apply(this, args));
		};
		addEventListener("mousedown", () => resolve());
	});
	await page.goto(`${studio.origin}/gallery`);
	const tile = page.getByRole("button", { name: tileName("Tide loop.webm") });
	await expect(tile.locator("img")).toHaveCount(0);
	await tile.hover();
	await page.mouse.down();
	await expect(tile.locator("img")).toBeVisible();
	await page.mouse.up();
	await expect(page.getByRole("dialog")).toBeVisible();
});

test("a file is written to the place that the user picks", async ({
	page,
	studio,
	browserName,
}) => {
	test.skip(
		browserName === "webkit",
		"The picker here needs storage that WebKit lacks in a private context.",
	);
	await page.addInitScript(() => {
		const showSaveFilePicker = async ({ suggestedName }: { suggestedName: string }) =>
			(await navigator.storage.getDirectory()).getFileHandle(suggestedName, { create: true });
		Object.assign(window, { showSaveFilePicker });
	});
	await openFile(page, studio, "Tide loop.webm");
	await page.getByRole("button", { name: "Save Tide loop.webm to…" }).click();
	await expect(page.getByRole("status").getByText("Saved.")).toBeVisible();
	const size = await page.evaluate(async () => {
		const place = await navigator.storage.getDirectory();
		return (await (await place.getFileHandle("Tide loop.webm")).getFile()).size;
	});
	expect(size).toBeGreaterThan(5 * 1024 * 1024);
});

test("Gallery reads older files on request, and Back closes a file", async ({
	page,
	start,
	folder,
}) => {
	await withStorage(join(folder, "data"), async (storage) => {
		for (let at = 70; at > 0; at--)
			await addFile(
				storage,
				join(folder, "tide.webp"),
				{ id: `file-${at}`, name: `File ${at}.webp`, type: "image/webp" },
				Date.now() + 1000 - at,
			);
	});
	const studio = await start();
	await enterStudio(page, studio);
	await page.goto(`${studio.origin}/gallery`);
	const files = page.getByRole("button", { name: /^Open File/ });
	await expect(files).toHaveCount(60);
	await page.getByRole("button", { name: "Load more" }).click();
	await expect(files).toHaveCount(70);
	await expect(page.getByRole("button", { name: "Load more" })).toHaveCount(0);
	await files.last().click();
	await expect(page.getByRole("dialog")).toBeVisible();
	await page.goBack();
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await expect(files).toHaveCount(70);
	await expect(files.last()).toBeFocused();
});

test("every studio page fits a phone", async ({ page, studio }) => {
	await page.setViewportSize({ width: 360, height: 740 });
	const fits = () =>
		expect
			.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
			.toBeLessThanOrEqual(0);
	for (const path of ["/", "/image", "/video", "/jobs", "/jobs/tide", "/gallery"]) {
		await page.goto(studio.origin + path);
		await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
		await fits();
	}
	await page.goto(`${studio.origin}/video`);
	await page.getByRole("combobox", { name: "Model" }).fill("reel");
	await page.getByRole("option", { name: "Reel 2 (Generate)" }).click();
	await expect(page.getByRole("link", { name: "Add a Fixture Provider key" })).toBeInViewport();
	await fits();
	await openFile(page, studio, "Tide study.webp");
	const dialog = page.getByRole("dialog");
	await expect(dialog.getByRole("button", { name: "Close" })).toBeInViewport();
	const picture = await dialog.getByAltText("Tide study.webp").boundingBox();
	const close = await dialog.getByRole("button", { name: "Close" }).boundingBox();
	expect((picture?.y ?? 0) + (picture?.height ?? 0)).toBeLessThanOrEqual(close?.y ?? 0);
	await dialog.getByRole("button", { name: "Close" }).click();
	await expect(dialog).toHaveCount(0);
});
