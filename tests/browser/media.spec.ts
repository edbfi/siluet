import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { enterStudio, openFile, reopen, test, tileName } from "./studio-test";

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const image = (page: Page) => page.getByRole("dialog").getByAltText("Tide study.webp");
const video = (page: Page) => page.getByLabel("Tide loop.webm", { exact: true });
const imageWidth = (page: Page) =>
	image(page).evaluate((element: HTMLImageElement) => element.naturalWidth);

/** Move the player and answer where it shows a picture. */
const seek = (page: Page, seconds: number) =>
	video(page).evaluate(async (player: HTMLVideoElement, seconds) => {
		const sought = new Promise((resolve, reject) => {
			player.addEventListener("seeked", resolve, { once: true });
			player.addEventListener("error", reject, { once: true });
		});
		player.currentTime = seconds;
		await sought;
		return player.currentTime;
	}, seconds);
const loaded = (page: Page) =>
	expect
		.poll(() => video(page).evaluate((player: HTMLVideoElement) => player.readyState))
		.toBeGreaterThanOrEqual(1);

test("private images and video load, and again after a restart", async ({
	page,
	start,
	studio,
}) => {
	const addresses: string[] = [];
	page.on("request", (request) => addresses.push(request.url()));
	await openFile(page, studio, "Tide study.webp");
	await expect.poll(() => imageWidth(page)).toBeGreaterThan(0);
	await expect(image(page)).toHaveAttribute("src", "/media/tide.webp");
	await page.getByRole("button", { name: "Older file" }).click();
	await loaded(page);
	expect(await seek(page, 2)).toBeCloseTo(2, 1);

	// A restart forgets every bearer. The player is there again once the owner gives the password.
	await studio.stop();
	const again = await start({ port: new URL(studio.origin).port });
	expect(again.origin).toBe(studio.origin);
	await reopen(page);
	await loaded(page);
	expect(await seek(page, 3)).toBeCloseTo(3, 1);
	expect(
		addresses.filter((address) => new URL(address).search && address.includes("/media/")),
	).toEqual([]);
	// Opened by itself, the address carries nothing and shows nothing.
	const direct = await page.request.get(`${studio.origin}/media/tide.webp`);
	expect(direct.status()).toBe(401);
});

test("looking through files, playing and saving one count as use, and what the page loads does not", async ({
	page,
	context,
	studio,
	browserName,
}) => {
	test.skip(browserName !== "chromium", "Only Chromium shows what its worker sends.");
	const sent: string[] = [];
	context.on("request", async (request) => {
		const { pathname } = new URL(request.url());
		const mark = (await request.allHeaders())["x-siluet-automatic"];
		const isWorker = !!request.serviceWorker();
		if (pathname === "/owner/session" && mark === "false") sent.push("use");
		if (isWorker && pathname.startsWith("/media/")) sent.push(`${pathname} ${mark}`);
	});
	const uses = () => sent.filter((entry) => entry === "use").length;
	await openFile(page, studio, "Tide study.webp");
	await expect.poll(uses).toBe(1);
	await expect.poll(() => sent).toContain("/media/tide.webp true");
	await page.getByRole("button", { name: "Older file" }).click();
	await loaded(page);
	await expect.poll(uses).toBe(2);
	expect(sent).not.toContain("/media/tide.webm false");
	await video(page).evaluate((player: HTMLVideoElement) => {
		player.muted = true;
		return player.play();
	});
	await expect.poll(uses).toBe(3);
	// As "Save to…" asks for it.
	await page.evaluate(() =>
		fetch("/media/tide.webm", { headers: { "x-siluet-automatic": "false" } }).then((reply) =>
			reply.arrayBuffer(),
		),
	);
	await expect.poll(() => sent).toContain("/media/tide.webm false");

	// Choosing files asks the studio for nothing either.
	await page.goto(`${studio.origin}/gallery`);
	await page.getByRole("button", { name: "Select", exact: true }).click();
	const before = uses();
	await page.getByRole("button", { name: /^Select .*Tide study\.webp$/ }).press("Space");
	await expect.poll(uses).toBe(before + 1);
	await page.getByRole("button", { name: "Select all" }).click();
	await expect.poll(uses).toBe(before + 2);
});

test("a forced reload still shows private files", async ({ page, studio, browserName }) => {
	await openFile(page, studio, "Tide study.webp");
	await expect.poll(() => imageWidth(page)).toBeGreaterThan(0);
	if (browserName === "chromium") {
		const devtools = await page.context().newCDPSession(page);
		await Promise.all([
			page.waitForEvent("load"),
			devtools.send("Page.reload", { ignoreCache: true }),
		]);
	} else
		await Promise.all([
			page.waitForEvent("load"),
			// Firefox alone skips the worker for this argument.
			page.evaluate(() => (location.reload as (force: boolean) => void)(true)),
		]);
	await page.getByRole("button", { name: tileName("Tide study.webp") }).click();
	await expect.poll(() => imageWidth(page)).toBeGreaterThan(0);
	await expect(image(page)).toHaveAttribute("src", "/media/tide.webp");
	await page.getByRole("button", { name: "Older file" }).click();
	await loaded(page);
});

test("a download is whole, keeps its name, and its code works once", async ({ page, studio }) => {
	await openFile(page, studio, "Tide loop.webm");
	const sent = page.waitForRequest((request) => request.url().endsWith("/download"));
	const [download] = await Promise.all([
		page.waitForEvent("download"),
		page.getByRole("button", { name: "Download Tide loop.webm" }).click(),
	]);
	expect(download.suggestedFilename()).toBe("Tide loop.webm");
	const saved = await readFile(await download.path());
	const clip = await readFile("tests/fixtures/tide-loop.webm");
	expect(saved.length).toBe(clip.length + 5 * 1024 * 1024);
	expect(digest(saved.subarray(0, clip.length))).toBe(digest(clip));
	expect(download.url()).toBe(`${studio.origin}/download`);
	const request = await sent;
	expect(request.method()).toBe("POST");
	await expect(page).toHaveURL(`${studio.origin}/gallery`);

	const replay = await page.request.post(`${studio.origin}/download`, {
		headers: { origin: studio.origin },
		form: { code: new URLSearchParams(request.postData() ?? "").get("code") ?? "" },
	});
	expect(replay.status()).toBe(401);
});

test("signing out in one tab clears the players in the others", async ({
	page,
	context,
	studio,
}) => {
	await openFile(page, studio, "Tide loop.webm");
	await loaded(page);
	const other = await context.newPage();
	await other.goto(studio.origin);
	await other.getByRole("button", { name: "Sign out" }).click();
	await expect(page).toHaveURL(`${studio.origin}/sign-in`);
	await expect(page.locator("video, img[src^='/media/']")).toHaveCount(0);
});

test.describe("without a service worker", () => {
	test.use({ serviceWorkers: "block" });

	test("images still load, and video offers the download", async ({ page, studio }) => {
		await openFile(page, studio, "Tide study.webp");
		await expect(image(page)).toHaveAttribute("src", /^blob:/, { timeout: 10_000 });
		await expect.poll(() => imageWidth(page)).toBeGreaterThan(0);
		await page.getByRole("button", { name: "Older file" }).click();
		await expect(page.getByText("This browser cannot play this video.")).toBeVisible();
		const [download] = await Promise.all([
			page.waitForEvent("download"),
			page.getByRole("button", { name: "Download Tide loop.webm" }).click(),
		]);
		expect(await download.failure()).toBeNull();
	});
});

test("a poster frame is taken from a private video", async ({ page, studio }) => {
	await openFile(page, studio, "Tide loop.webm");
	await loaded(page);
	// Gallery makes a poster as well, with a player of its own. Its tile shows it afterwards.
	const tile = page.getByRole("button", { name: tileName("Tide loop.webm"), includeHidden: true });
	await expect(tile.locator("img")).toHaveCount(1, { timeout: 15_000 });
	const built = await Bun.build({
		entrypoints: ["src/lib/media/poster.ts"],
		format: "cjs",
		target: "browser",
	});
	const code = await built.outputs[0].text();
	const poster = await page.evaluate(async (code) => {
		const module = { exports: {} as { capturePoster(url: string): Promise<Blob | null> } };
		new Function("module", "exports", code)(module, module.exports);
		const blob = await module.exports.capturePoster("/media/tide.webm");
		if (!blob) return null;
		const { width, height } = await createImageBitmap(blob);
		return { type: blob.type, width, height, left: document.querySelectorAll("video").length };
	}, code);
	expect(poster).toMatchObject({ width: 640, left: 1 });
	expect(poster?.type).toMatch(/^image\/(webp|jpeg)$/);
});

test("a poster made in the browser becomes the video's preview @routes", async ({
	page,
	studio: _,
}) => {
	// `@routes` is for the `studio` fixture, which keeps Home from saving one first.
	// Home and Gallery would make the poster by themselves, so this runs on another page.
	await expect(page.getByLabel("Current password")).toBeVisible();
	const image = [...(await readFile("tests/fixtures/tide-study.webp"))];
	// The page's own requests carry the tab's session.
	const put = (id: string, bytes: number[]) =>
		page.evaluate(
			async ([id, bytes]) =>
				(await fetch(`/media/${id}/poster`, { method: "PUT", body: new Uint8Array(bytes) })).status,
			[id, bytes] as const,
		);
	expect(await put("tide.webm", [1, 2])).toBe(415);
	expect(await put("tide.webp", image)).toBe(404);
	expect(await put("tide.webm", image)).toBe(204);
	const preview = await page.evaluate(async () => {
		const response = await fetch("/media/tide.webm.preview");
		return [response.status, response.headers.get("content-type")];
	});
	expect(preview).toEqual([200, "image/webp"]);
});

test("the worker starts with the first file shown, and not on a first visit", async ({
	page,
	start,
}) => {
	const workers = () =>
		page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length);
	const studio = await start();
	await page.goto(studio.origin);
	await expect(page.getByLabel("Password")).toBeVisible();
	expect(await workers()).toBe(0);
	await enterStudio(page, studio);
	await expect.poll(workers).toBe(1);
});
