import { createHash } from "node:crypto";
import { readdir, readFile, rm } from "node:fs/promises";
import {
	type Response as BrowserResponse,
	expect,
	type Locator,
	type Page,
} from "@playwright/test";
import sharp from "sharp";
import { rssUnit } from "../../scripts/gallery/text-frame-measurement";
import { rssCeilingsMiB } from "../../src/lib/server/services/gallery/budgets";
import { createDerivedDraft } from "../../src/lib/shared/image-studio/derived";
import {
	galleryStatement,
	largeGalleryStatement,
} from "../../src/lib/shared/image-studio/derived-review";
import { createSeedreamDraft } from "../../src/lib/shared/image-studio/seedream";
import { d4Acknowledgement } from "../../src/lib/shared/media-catalog/filtering";
import { queueRowFor } from "../../src/lib/shared/media-catalog/image-queue";
import {
	type GalleryFixture,
	type GalleryFixtureName,
	galleryBoundsDirectory,
} from "../fixtures/gallery-bounds";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { claimOwner, ownerRequest, signedInPage } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { savedClip } from "./saved-clip";
import { loadSavedVideo, playsH264 } from "./saved-video-playback";
import { test } from "./studio-test";
import { peakEnv, readPeak } from "./text-frame-studio";

// G13's raised Gallery limits in the built app (catalog engine spec, "Gallery size limits";
// D5): 20 MP and 80 MiB images save from one transfer, reopen offline, download unchanged and
// stay within the tab's read cap. G13b's 8K profile does the same for Poyo.ai kling-4.0-image's
// 8192² PNG at 257 MiB. Generate only the fixtures used by the selected journeys, once per worker.
// The directory is registered before generation so a timed-out test still removes it.

type Studio = Awaited<ReturnType<typeof startStudio>>;
const MiB = 1024 * 1024;
const files: Partial<Record<GalleryFixtureName, GalleryFixture>> = {};
let fixtureDirectory: Awaited<ReturnType<typeof galleryBoundsDirectory>> | undefined;
async function bound(name: GalleryFixtureName) {
	fixtureDirectory ??= await galleryBoundsDirectory();
	files[name] ??= (await fixtureDirectory.generate([name])).files[name];
	return files[name];
}
test.afterAll(async () => {
	test.setTimeout(60_000);
	await fixtureDirectory?.remove();
});
const bytesOf = async (fixture: GalleryFixture) => new Uint8Array(await readFile(fixture.path));
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
/** What a download is checked by: its SHA-256 and length, against the fixture's. */
const identity = (bytes: Uint8Array) => ({ sha256: digest(bytes), size: bytes.length });
async function fileIdentity(path: string) {
	const hash = createHash("sha256");
	let size = 0;
	for await (const chunk of Bun.file(path).stream()) {
		hash.update(chunk);
		size += chunk.length;
	}
	return { sha256: hash.digest("hex"), size };
}
const expected = (fixture: GalleryFixture) => ({ sha256: fixture.sha256, size: fixture.size });

/** One job's image: its bytes and type, and for a paced body the milliseconds per MiB. */
type Media = {
	bytes: Uint8Array<ArrayBuffer>;
	pace?: number;
	type?: string;
	beforeLast?: (sent: number) => Promise<void>;
};
/**
 * Poyo.ai's submit, status and result link for any number of jobs, each with its own image.
 * A paced body streams 1 MiB at a time with `pace` ms between, under Bun.serve's 10 s idle timeout.
 */
function galleryProvider(complete?: Promise<void>) {
	const media = new Map<string, Media>();
	let next: Media | undefined;
	let count = 0;
	const fixtures = startProviderFixtures(async (request, path) => {
		if (path === "/poyo/submit" && request.method === "POST") {
			const id = `poyo-g13-${++count}`;
			if (!next) throw new Error("No image is set for the next job.");
			media.set(id, next);
			return Response.json({ code: 200, data: { task_id: id } });
		}
		const status = path.match(/^\/poyo\/status\/(poyo-g13-\d+)$/)?.[1];
		if (status) {
			await complete;
			return Response.json({
				code: 200,
				data: {
					task_id: status,
					status: "finished",
					credits_amount: 7,
					files: [
						{
							file_type: "image",
							file_url: `https://93.184.216.34/result/image?job=${status}&expires=fixture-token`,
						},
					],
				},
			});
		}
		if (path === "/media/image") {
			const image = media.get(new URL(request.url).searchParams.get("job") ?? "");
			if (!image) return new Response(null, { status: 404 });
			const headers = {
				"content-type": image.type ?? "image/png",
				"content-length": String(image.bytes.length),
			};
			if (!image.pace && !image.beforeLast) return new Response(image.bytes, { headers });
			const { pace } = image;
			let offset = 0;
			const body = new ReadableStream<Uint8Array>({
				async pull(controller) {
					if (offset >= image.bytes.length) return controller.close();
					if (offset && pace) await Bun.sleep(pace);
					if (offset + MiB >= image.bytes.length) await image.beforeLast?.(offset);
					controller.enqueue(image.bytes.subarray(offset, offset + MiB));
					offset += MiB;
				},
			});
			return new Response(body, { headers });
		}
		return null;
	});
	return {
		fixtures,
		/** The image the next submitted job delivers. */
		deliver(image: Media) {
			next = image;
		},
		transfers: () => fixtures.requests.filter((row) => row.path === "/media/image").length,
	};
}

/** A Studio with the provider connected and every outbound browser request aborted. */
async function openStudio(
	page: Page,
	provider: ReturnType<typeof galleryProvider>,
	measure = false,
	directory?: string,
) {
	const dir = directory ?? (await createOwnerDirectory());
	const env = provider.fixtures.env;
	const server = await startStudio(dir, "0", false, measure ? peakEnv(dir, env) : env);
	const origin = server.origin.origin;
	const outbound: string[] = [];
	await page.route(/^https?:/, (route) => {
		if (new URL(route.request().url()).origin === origin) return route.fallback();
		outbound.push(new URL(route.request().url()).hostname);
		return route.abort();
	});
	await expect.poll(server.token).not.toBe("");
	await claimOwner(page, server, crypto.randomUUID());
	const connected = await ownerRequest(page).post(`${origin}/settings/providers/poyo?/connect`, {
		headers: { origin, accept: "text/html" },
		form: { provider: "poyo", key: providerFixtureKeys.poyo },
	});
	expect(connected.ok()).toBe(true);
	return { dir, server, origin, outbound };
}

/** Queue one Seedream request through Review, as the composer would, and return its job ID. */
async function queueSeedream(page: Page, origin: string) {
	const input = {
		draft: { ...createSeedreamDraft("poyo"), prompt: "A lighthouse in heavy fog." },
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	};
	const post = (path: string, data: unknown) =>
		ownerRequest(page).post(origin + path, { data, headers: { origin } });
	const review = await (await post("/image/review", input)).json();
	const queued = await post("/image/queue", {
		...input,
		token: review.token,
		acceptUnknown: review.requiresConsent,
	});
	expect(queued.ok()).toBe(true);
	return ((await queued.json()) as { jobId: string }).jobId;
}

/** Queue a derived row from the composer at `resolution`, checking Review's Gallery statement. */
async function queueDerived(page: Page, origin: string, model: string, resolution: string) {
	await page.goto(`${origin}/image`);
	await page.getByLabel("Model", { exact: true }).selectOption(`poyo:${model}`);
	await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("A glacier at noon.");
	await page.getByLabel("Resolution", { exact: true }).selectOption(resolution);
	const review = page.getByRole("region", { name: "Review request" });
	await review.getByRole("button", { name: "Review request" }).click();
	// No request bounds a derived row's output, so Review states Gallery's 20 MP limit.
	await expect(review.getByText(galleryStatement)).toBeVisible();
	// The bundled basis prices these rows until the bundled feed expires; then Review asks consent.
	const queue = review.getByRole("button", { name: "Queue 1 request" });
	const consent = review.getByLabel("I accept the unknown cost of this request.");
	await expect(consent.or(queue.and(page.locator(":enabled")))).not.toHaveCount(0);
	if (await consent.count()) await consent.check();
	await queue.click();
	await viewQueuedJob(page);
	const open = page.getByRole("article").getByRole("link", { name: "Open saved image" });
	await expect(open).toBeVisible({ timeout: 60_000 });
	return ((await open.getAttribute("href")) ?? "").split("/").at(-1) ?? "";
}

/**
 * Queue kling-4.0-image at 8K and 1:1 from the composer: Review states the 8K profile's limits,
 * and Queue takes the D4 acknowledgement and, while no price is known, the consent. Returns the
 * job Jobs opens on.
 */
async function queueKling8K(page: Page, origin: string) {
	await page.goto(`${origin}/image`);
	await page.getByLabel("Model", { exact: true }).selectOption("poyo:kling-4.0-image");
	await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("A glacier at noon.");
	await page.getByLabel("Resolution", { exact: true }).selectOption("8K");
	await page.getByLabel("Size", { exact: true }).selectOption("1:1");
	const review = page.getByRole("region", { name: "Review request" });
	await review.getByRole("button", { name: "Review request" }).click();
	await expect(review.getByText(largeGalleryStatement)).toBeVisible();
	await review.getByLabel(d4Acknowledgement("both"), { exact: true }).check();
	const queue = review.getByRole("button", { name: "Queue 1 request" });
	const consent = review.getByLabel("I accept the unknown cost of this request.");
	await expect(consent.or(queue.and(page.locator(":enabled")))).not.toHaveCount(0);
	if (await consent.count()) await consent.check();
	await queue.click();
	await viewQueuedJob(page);
	return new URL(page.url()).pathname.slice("/jobs/".length);
}

/** Wait until Jobs shows `jobId`'s library state. */
async function library(page: Page, origin: string, jobId: string, text: string, timeout: number) {
	await page.goto(`${origin}/jobs`);
	await expect(page.locator(`#job-${jobId}-library`)).toHaveText(text, { timeout });
}

async function download(page: Page, link: Locator) {
	const [file] = await Promise.all([page.waitForEvent("download"), link.press("Enter")]);
	return identity(await readFile(await file.path()));
}

async function exportImage(page: Page, dir: string, jobId: string) {
	const response = page.waitForResponse(
		(r) => new URL(r.url()).pathname === `/gallery/${jobId}/export`,
	);
	await page.getByRole("button", { name: "Export on this machine" }).click();
	const result = await response;
	expect(result.status()).toBe(200);
	const { path } = await result.json();
	expect(path.startsWith(`${dir}/exports/siluet-image-${jobId.slice(0, 8)}-`)).toBe(true);
	await expect(page.getByText(`Exported to ${path}`, { exact: true })).toBeVisible();
	return fileIdentity(path);
}

/** Restart the Studio with the provider stopped, so only Siluet's own data remains. */
async function restartOffline(
	studio: { dir: string; server: Studio },
	provider: ReturnType<typeof galleryProvider>,
) {
	await provider.fixtures.stop();
	const port = studio.server.origin.port;
	await studio.server.stop();
	studio.server = await startStudio(studio.dir, port, false, provider.fixtures.env);
}

async function cleanup(
	studio: { dir: string; server?: Studio } | undefined,
	provider: ReturnType<typeof galleryProvider>,
) {
	await studio?.server?.stop();
	await provider.fixtures.stop();
	if (studio) await rm(studio.dir, { recursive: true, force: true });
}

test("a 20 MP PNG from nano-banana-pro 4K saves under Review's statement, reopens offline and downloads unchanged", async ({
	page,
}) => {
	test.setTimeout(240_000);
	page.setDefaultTimeout(30_000);
	const png20 = await bound("png20");
	const provider = galleryProvider();
	provider.deliver({ bytes: await bytesOf(png20) });
	let studio: Awaited<ReturnType<typeof openStudio>> | undefined;
	try {
		studio = await openStudio(page, provider);
		const { origin } = studio;
		const jobId = await queueDerived(page, origin, "nano-banana-pro", "4K");
		const short = jobId.slice(0, 8);
		expect(provider.transfers()).toBe(1);
		await restartOffline(studio, provider);

		const href = `/gallery/${jobId}`;
		// The streamed GET declares its verified length as X-Siluet-Length (journey 7).
		const shown = page.waitForResponse(
			(response) => new URL(response.url()).pathname === `${href}/media`,
		);
		await page.goto(origin + href);
		expect((await shown).headers()["x-siluet-length"]).toBe(String(png20.size));
		await expect(page.getByText("PNG · 5000 × 4000")).toBeVisible();
		const image = page.getByRole("img", { name: `Saved image from job ${short}` });
		await expect
			.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
			.toBe(5000);
		const viewer = page.getByRole("link", { name: "Download image", exact: true });
		expect(await download(page, viewer)).toEqual(expected(png20));
		await page.goto(`${origin}/gallery`);
		const tile = page.getByRole("link", { name: `Download image ${short}` });
		expect(await download(page, tile)).toEqual(expected(png20));
		expect(studio.outbound).toEqual([]);
	} finally {
		await cleanup(studio, provider);
	}
});

test("flux-3-klein's 4K tier saves a 4096 × 4096 image, reopens offline and downloads it unchanged", async ({
	page,
}) => {
	test.setTimeout(180_000);
	page.setDefaultTimeout(30_000);
	const flux4k = await bound("flux4k");
	const provider = galleryProvider();
	provider.deliver({ bytes: await bytesOf(flux4k) });
	let studio: Awaited<ReturnType<typeof openStudio>> | undefined;
	try {
		studio = await openStudio(page, provider);
		const jobId = await queueDerived(page, studio.origin, "flux-3-klein", "4K");
		expect(provider.transfers()).toBe(1);
		await restartOffline(studio, provider);
		await page.goto(`${studio.origin}/gallery/${jobId}`);
		await expect(page.getByText("PNG · 4096 × 4096")).toBeVisible();
		const viewer = page.getByRole("link", { name: "Download image", exact: true });
		expect(await download(page, viewer)).toEqual(expected(flux4k));
		expect(studio.outbound).toEqual([]);
	} finally {
		await cleanup(studio, provider);
	}
});

test("an image of exactly 80 MiB saves, reopens offline and downloads unchanged", async ({
	page,
}) => {
	test.setTimeout(180_000);
	page.setDefaultTimeout(30_000);
	const encodedBound = await bound("encodedBound");
	expect(encodedBound.size).toBe(80 * MiB);
	const provider = galleryProvider();
	provider.deliver({ bytes: await bytesOf(encodedBound) });
	let studio: Awaited<ReturnType<typeof openStudio>> | undefined;
	try {
		studio = await openStudio(page, provider);
		const jobId = await queueSeedream(page, studio.origin);
		await library(page, studio.origin, jobId, "Saved", 60_000);
		await restartOffline(studio, provider);
		await page.goto(`${studio.origin}/gallery/${jobId}`);
		await expect(page.getByText("PNG · 1000 × 1000")).toBeVisible();
		const viewer = page.getByRole("link", { name: "Download image", exact: true });
		expect(await download(page, viewer)).toEqual(expected(encodedBound));
		expect(provider.transfers()).toBe(1);
		expect(studio.outbound).toEqual([]);
	} finally {
		await cleanup(studio, provider);
	}
});

test("80 MiB at 2 MiB/s saves in one transfer", { tag: "@server-timing" }, async ({ page }) => {
	test.setTimeout(240_000);
	page.setDefaultTimeout(30_000);
	const encodedBound = await bound("encodedBound");
	const provider = galleryProvider();
	// 1 MiB every 500 ms is 2 MiB/s.
	provider.deliver({ bytes: await bytesOf(encodedBound), pace: 500 });
	let studio: Awaited<ReturnType<typeof openStudio>> | undefined;
	try {
		studio = await openStudio(page, provider);
		const started = performance.now();
		const jobId = await queueSeedream(page, studio.origin);
		await library(page, studio.origin, jobId, "Saved", 120_000);
		expect(performance.now() - started).toBeGreaterThan(30_000);
		expect(provider.transfers()).toBe(1);
		await page.goto(`${studio.origin}/gallery/${jobId}`);
		const viewer = page.getByRole("link", { name: "Download image", exact: true });
		expect(await download(page, viewer)).toEqual(expected(encodedBound));
		expect(studio.outbound).toEqual([]);
	} finally {
		await cleanup(studio, provider);
	}
});

/**
 * On Linux, the peak resident memory of the browser this worker launched and of every
 * process in its tree (renderers, GPU and utility processes, whatever their names), read from
 * `/proc`, largest first. Recorded, never gated.
 */
async function recordBrowserMemory() {
	if (process.platform !== "linux") return null;
	const proc = (path: string) => readFile(`/proc/${path}`, "utf8").catch(() => "");
	// Each thread lists the children it started, so read every thread's list.
	const children = async (parent: number) => {
		const threads = await readdir(`/proc/${parent}/task`).catch(() => []);
		const lists = await Promise.all(threads.map((task) => proc(`${parent}/task/${task}/children`)));
		return lists.join(" ").split(/\s+/).filter(Boolean).map(Number);
	};
	const peaks: number[] = [];
	// The browser's root is the first Chromium or Firefox process below this worker; below it, every
	// descendant belongs to the browser.
	const walk = async (parent: number, inBrowser: boolean): Promise<void> => {
		for (const pid of await children(parent)) {
			const browser = inBrowser || /chrom|headless|firefox/i.test(await proc(`${pid}/comm`));
			const kib = browser && (await proc(`${pid}/status`)).match(/^VmHWM:\s+(\d+) kB$/m)?.[1];
			if (kib) peaks.push(Math.ceil(Number(kib) / 1024));
			await walk(pid, browser);
		}
	};
	await walk(process.pid, false);
	return peaks.sort((a, b) => b - a);
}

test("ten simultaneous 8K results use private WebP tiles and download the original offline", async ({
	page,
	browserName,
}) => {
	test.setTimeout(220_000);
	await page.setViewportSize({ width: 1560, height: 1550 });
	// Share one compact original across ten independent provider tasks. The 257 MiB boundary
	// PNG is checked separately. Draw an E with strokes just under two thumbnail pixels wide.
	const mark = Buffer.from(
		'<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="800"><path fill="none" stroke="#fff" stroke-width="24" d="M1152 80H448V720H1152M448 400H1152"/></svg>',
	);
	const bytes = await sharp({
		create: { width: 8192, height: 8192, channels: 4, background: "#16436580" },
	})
		.composite([{ input: mark }])
		.png()
		.toBuffer();
	const completed = Promise.withResolvers<void>();
	const unit = await rssUnit();
	const provider = galleryProvider(completed.promise);
	let studio: Awaited<ReturnType<typeof openStudio>> | undefined;
	try {
		studio = await openStudio(page, provider, true);
		const { origin } = studio;
		provider.deliver({ bytes });
		const operationKey = {
			provider: "poyo",
			model: "kling-4.0-image",
			route: "POST /api/generate/submit",
			operation: "text-to-image",
		} as const;
		const row = queueRowFor(operationKey);
		if (!row) throw new Error("Missing Kling 8K composer");
		const post = async (path: string, data: unknown) => {
			const response = await ownerRequest(page).post(origin + path, { data, headers: { origin } });
			expect(response.ok(), path).toBe(true);
			return response.json();
		};
		const jobs: string[] = [];
		for (let i = 0; i < 10; i++) {
			const draft = {
				...createDerivedDraft(row, `A harbour in winter ${i + 1}`),
				options: { resolution: "8K", size: "1:1" },
			};
			const request = { draft, operationKey, count: 1, retryLimit: 0, acceptUnknown: false };
			const review = await post("/image/review", request);
			const queued = await post("/image/queue", {
				...request,
				token: review.token,
				acceptUnknown: review.requiresConsent,
				acknowledgeD4: true,
			});
			jobs.push(queued.jobId);
		}
		expect(new Set(jobs).size).toBe(10);
		await expect
			.poll(() => provider.fixtures.requests.filter(({ path }) => path === "/poyo/submit").length)
			.toBe(10);
		expect(provider.transfers()).toBe(0);
		const originals: string[] = [];
		const media = (url: URL) => url.pathname.endsWith("/media");
		await page.route(media, (route) => {
			originals.push(route.request().url());
			return route.abort();
		});
		await page.goto(`${origin}/jobs`);
		const start = performance.now();
		completed.resolve();
		await expect(page.locator("[data-library]").filter({ hasText: /^Saved$/ })).toHaveCount(10, {
			timeout: 150_000,
		});
		expect(provider.transfers()).toBe(10);
		await page.goto("about:blank");
		const previews = new Map<string, Promise<Buffer>>();
		const capture = (response: BrowserResponse) => {
			const path = new URL(response.url()).pathname;
			if (path.endsWith("/thumbnail")) previews.set(path, response.body());
		};
		page.on("response", capture);
		const grid = performance.now();
		await page.goto(`${origin}/gallery`);
		const tiles = page.getByRole("list", { name: "Saved media" }).locator("img");
		await expect
			.poll(
				async () =>
					originals.length > 0 ||
					(await tiles.evaluateAll(
						(images: HTMLImageElement[]) =>
							images.filter(
								(image) =>
									image.complete &&
									image.naturalWidth === 640 &&
									image.naturalHeight === 480 &&
									image.getBoundingClientRect().bottom <= innerHeight &&
									image.getBoundingClientRect().top >= 0 &&
									image.clientWidth > 0,
							).length,
					)) === 10,
				{ timeout: 60_000 },
			)
			.toBe(true);
		expect(originals).toEqual([]);
		const shown = performance.now();
		page.off("response", capture);
		// At the widest one-column tile (two 15rem columns plus their 1rem gap,
		// less the card borders), the browser must resolve all three bars of the E.
		const detail = await tiles.first().evaluate((image: HTMLImageElement) => {
			const canvas = document.createElement("canvas");
			canvas.width = 494;
			canvas.height = 370;
			const context = canvas.getContext("2d");
			if (!context) throw new Error("Missing browser canvas");
			context.drawImage(image, 0, 0, canvas.width, canvas.height);
			const column = context.getImageData(canvas.width / 2, 0, 1, canvas.height).data;
			let strokes = 0;
			for (let i = 4; i < column.length; i += 4)
				if (column[i] > 130 && column[i - 4] <= 130) strokes++;
			return { strokes, marginAlpha: column[3] };
		});
		expect(detail).toEqual({ strokes: 3, marginAlpha: 128 });
		const browserPeaksMiB = browserName === "webkit" ? null : await recordBrowserMemory();
		expect(previews.size).toBe(10);
		for (const id of jobs) {
			const tile = await previews.get(`/gallery/${id}/thumbnail`);
			if (!tile) throw new Error("Missing Gallery thumbnail");
			expect(tile.length).toBeLessThanOrEqual(256 * 1024);
			expect(await sharp(tile).metadata()).toMatchObject({
				format: "webp",
				width: 640,
				height: 480,
				hasAlpha: true,
			});
		}
		const removed = await ownerRequest(page).post(`${origin}/settings/providers/poyo?/remove`, {
			headers: { origin, accept: "text/html" },
			form: { provider: "poyo" },
		});
		expect(removed.ok()).toBe(true);
		await restartOffline(studio, provider);
		const serverPeakBytes = await readPeak(studio.dir, unit);
		expect(serverPeakBytes).toBeGreaterThan(0);
		// Preserve the existing D5 ceiling for two concurrent 8K Saves.
		expect(serverPeakBytes).toBeLessThanOrEqual(rssCeilingsMiB.saves67 * MiB);
		if (browserPeaksMiB) expect(browserPeaksMiB.length).toBeGreaterThan(0);
		const report = {
			browserName,
			saveAndDisplayMs: Math.round(shown - start),
			displayMs: Math.round(shown - grid),
			serverPeakBytes,
			browserPeaksMiB,
		};
		test.info().annotations.push({ type: "Gallery 8K", description: JSON.stringify(report) });
		console.log("Gallery 8K", JSON.stringify(report));
		for (const job of jobs) {
			await page.goto(`${origin}/gallery/${job}`);
			expect(await exportImage(page, studio.dir, job)).toEqual(identity(bytes));
		}
		expect(originals).toEqual([]);
		await page.unroute(media);
		await page.goto(`${origin}/gallery`);
		const link = page.getByRole("link", { name: `Download image ${jobs[0].slice(0, 8)}` });
		expect(await download(page, link)).toEqual(identity(bytes));
		expect(studio.outbound).toEqual([]);
	} finally {
		completed.resolve();
		await cleanup(studio, provider);
	}
});

async function holdDownloads(page: Page, origin: string, count: number) {
	// End any lazy reads from Jobs before observing requests on the grid.
	await page.goto("about:blank");
	const held: { path: string; release: () => void }[] = [];
	await page.route(
		(url) => url.pathname.endsWith("/media"),
		async (route) => {
			const { promise, resolve } = Promise.withResolvers<void>();
			held.push({ path: new URL(route.request().url()).pathname, release: resolve });
			await promise;
			return route.fallback();
		},
	);
	await page.goto(`${origin}/gallery`);
	await expect(page.locator("[data-read-cap]")).toHaveAttribute("data-read-cap", String(594 * MiB));
	await expect(
		page
			.getByRole("list", { name: "Saved media" })
			.getByRole("link", { name: /^Image / })
			.locator('img[src^="blob:"]'),
	).toHaveCount(count, { timeout: 60_000 });
	expect(held).toEqual([]);
	return held;
}

test("on /gallery, three 80 MiB downloads read together while a fourth waits for a read", async ({
	page,
}) => {
	test.setTimeout(300_000);
	page.setDefaultTimeout(30_000);
	const encodedBound = await bound("encodedBound");
	const bytes = await bytesOf(encodedBound);
	const provider = galleryProvider();
	let studio: Awaited<ReturnType<typeof openStudio>> | undefined;
	try {
		studio = await openStudio(page, provider);
		const { origin } = studio;
		const jobs: string[] = [];
		for (let i = 0; i < 4; i++) {
			provider.deliver({ bytes });
			const jobId = await queueSeedream(page, origin);
			await library(page, origin, jobId, "Saved", 60_000);
			jobs.push(jobId);
		}

		const held = await holdDownloads(page, origin, jobs.length);
		const links = jobs.map((jobId) =>
			page.getByRole("link", { name: `Download image ${jobId.slice(0, 8)}` }),
		);
		const first = page.waitForEvent("download");
		for (const link of links) await link.click();
		// Each passes its saved 80 MiB, so three shares (240 MiB) fit the 337 MiB the downloads
		// may pin, and three read together; the fourth waits for one of the downloads' three reads.
		await expect.poll(() => held.length).toBe(3);
		await expect(links[3]).toHaveAttribute("aria-busy", "true");
		await expect(page.getByText("Preparing download…")).toHaveCount(4);
		await page.waitForTimeout(1_000);
		expect(held.map(({ path }) => path)).toEqual([0, 1, 2].map((i) => `/gallery/${jobs[i]}/media`));
		held[0]?.release();
		expect(identity(await readFile(await (await first).path()))).toEqual(expected(encodedBound));
		await expect(links[0]).not.toHaveAttribute("aria-busy");
		// Its read is free, and its link's 80 MiB still fits beside the fourth share: it reads now.
		await expect.poll(() => held.length).toBe(4);
		expect(held[3]?.path).toBe(`/gallery/${jobs[3]}/media`);
		for (const read of held) read.release();
		expect(studio.outbound).toEqual([]);
	} finally {
		await cleanup(studio, provider);
	}
});

test("complete images over 20 MP, up to 25 MP, are held as unsupported, never as Download failed", async ({
	page,
}) => {
	test.setTimeout(180_000);
	page.setDefaultTimeout(30_000);
	const provider = galleryProvider();
	let studio: Awaited<ReturnType<typeof openStudio>> | undefined;
	try {
		studio = await openStudio(page, provider);
		for (const fixture of [await bound("over20"), await bound("verification25")]) {
			provider.deliver({ bytes: await bytesOf(fixture) });
			const jobId = await queueSeedream(page, studio.origin);
			await library(
				page,
				studio.origin,
				jobId,
				"Not saved · this image is outside the Gallery profile",
				60_000,
			);
		}
		await expect(page.getByText("Download failed")).toHaveCount(0);
		// Each was read once and classified, not retried as a failed download.
		expect(provider.transfers()).toBe(2);
		expect(studio.outbound).toEqual([]);
	} finally {
		await cleanup(studio, provider);
	}
});

// G13b: Poyo.ai kling-4.0-image's 8K tier, saved on the 8K profile. These journeys are the
// browser gate: Chromium and Firefox must show and download an 8192² PNG of 257 MiB.

test("Kling Image 4.0's 8K PNG saves under the 8K statement, reopens offline and downloads unchanged", async ({
	page,
	browserName,
}) => {
	test.setTimeout(300_000);
	page.setDefaultTimeout(60_000);
	const png67 = await bound("png67");
	expect(png67.size).toBe(257 * MiB);
	const provider = galleryProvider();
	provider.deliver({ bytes: await bytesOf(png67) });
	let studio: Awaited<ReturnType<typeof openStudio>> | undefined;
	try {
		studio = await openStudio(page, provider);
		const { origin } = studio;
		const jobId = await queueKling8K(page, origin);
		const short = jobId.slice(0, 8);
		await library(page, origin, jobId, "Saved", 120_000);
		expect(provider.transfers()).toBe(1);
		await restartOffline(studio, provider);

		const href = `/gallery/${jobId}`;
		const reads: string[] = [];
		page.on("request", (r) => {
			if (new URL(r.url()).pathname === `${href}/media`) reads.push(r.url());
		});
		await page.goto(origin + href);
		const load = page.getByRole("button", { name: "Load full-size image" });
		await expect(load).toBeVisible({ timeout: 5000 });
		expect(await exportImage(page, studio.dir, jobId)).toEqual(expected(png67));
		expect(reads).toEqual([]);
		expect(studio.outbound).toEqual([]);
		// Chromium and Firefox qualify the full-size view. WebKit proves the offline export
		// without asking its renderer to hold a 257 MiB Blob and the decoded pixels.
		if (browserName === "webkit") return;
		const shown = page.waitForResponse(
			(response) => new URL(response.url()).pathname === `${href}/media`,
		);
		await load.click();
		expect((await shown).headers()["x-siluet-length"]).toBe("269484032");
		await expect(page.getByText("PNG · 8192 × 8192")).toBeVisible();
		// The browser reads and decodes the whole 8K image in the viewer, which takes seconds
		// under load, so the poll waits as long as the page does.
		const image = page.getByRole("img", { name: `Saved image from job ${short}` });
		await expect
			.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth), {
				timeout: 60_000,
			})
			.toBe(8192);
		await expect(page.getByText("could not be opened here")).toHaveCount(0);
		const viewer = page.getByRole("link", { name: "Download image", exact: true });
		expect(await download(page, viewer)).toEqual(expected(png67));
		await page.goto(`${origin}/gallery`);
		const tile = page.getByRole("link", { name: `Download image ${short}` });
		expect(await download(page, tile)).toEqual(expected(png67));
		expect(studio.outbound).toEqual([]);
	} finally {
		await cleanup(studio, provider);
	}
});

test("8K PNG at 1.5 MiB/s saves in one transfer", { tag: "@server-timing" }, async ({ page }) => {
	// About 171 s of transfer, under the 8K profile's 241 s, plus the Studio's setup.
	test.setTimeout(360_000);
	page.setDefaultTimeout(30_000);
	const png67 = await bound("png67");
	const provider = galleryProvider();
	// 1 MiB every 667 ms is about 1.5 MiB/s.
	provider.deliver({ bytes: await bytesOf(png67), pace: 667 });
	let studio: Awaited<ReturnType<typeof openStudio>> | undefined;
	try {
		studio = await openStudio(page, provider);
		const started = performance.now();
		const jobId = await queueKling8K(page, studio.origin);
		await library(page, studio.origin, jobId, "Saved", 280_000);
		expect(performance.now() - started).toBeGreaterThan(150_000);
		expect(provider.transfers()).toBe(1);
		expect(studio.outbound).toEqual([]);
	} finally {
		await cleanup(studio, provider);
	}
});

test("on Kling's 8K profile, a PNG over 8192², up to 1.25 ×, and a JPEG over 20 MP are held as unsupported", async ({
	page,
}) => {
	test.setTimeout(300_000);
	page.setDefaultTimeout(30_000);
	const provider = galleryProvider();
	let studio: Awaited<ReturnType<typeof openStudio>> | undefined;
	try {
		studio = await openStudio(page, provider);
		for (const [fixture, type] of [
			[await bound("over67"), "image/png"],
			[await bound("verification84"), "image/png"],
			[await bound("jpegOver20"), "image/jpeg"],
		] as const) {
			provider.deliver({ bytes: await bytesOf(fixture), type });
			const jobId = await queueKling8K(page, studio.origin);
			await library(
				page,
				studio.origin,
				jobId,
				"Not saved · this image is outside the Gallery profile",
				120_000,
			);
		}
		await expect(page.getByText("Download failed")).toHaveCount(0);
		// Each was read once and classified, not retried as a failed download.
		expect(provider.transfers()).toBe(3);
		expect(studio.outbound).toEqual([]);
	} finally {
		await cleanup(studio, provider);
	}
});

/** Pause a real 257 MiB response after the first chunk, through the WebP encode and decode. */
async function mixedRead(page: Page, id: string, dir: string, releaseSave: () => void) {
	const session = await signedInPage(page, "resume", "/owner/resume", {}, "key");
	expect(session.status).toBe(200);
	const paused = await page.evaluateHandle(
		async ({ id, bearer }) => {
			const headers = { authorization: `Bearer ${bearer}` };
			const original = await fetch(`/gallery/${id}/media`, { headers });
			const reader = original.body?.getReader();
			if (!original.ok || !reader) throw new Error("Missing original");
			const first = await reader.read();
			if (first.done) throw new Error("Empty original");
			const preview = await fetch(`/gallery/${id}/thumbnail`, { headers });
			const tile = await preview.blob();
			const bitmap = await createImageBitmap(tile);
			const dimensions = [bitmap.width, bitmap.height];
			bitmap.close();
			const started = performance.now();
			const exporting = fetch(`/gallery/${id}/export`, { method: "POST", headers }).then(
				async (copy) => {
					if (!copy.ok) throw new Error("Missing export");
					const { path } = await copy.json();
					return { path, exportMs: Math.round(performance.now() - started) };
				},
			);
			return {
				reader,
				exporting,
				first: first.value,
				tileBytes: tile.size,
				type: tile.type,
				dimensions,
			};
		},
		{ id, bearer: session.body.bearer },
	);
	// Release Save only after the export has actually started copying the original.
	const folder = `${dir}/exports`;
	await expect
		.poll(
			async () => {
				const part = (await readdir(folder).catch(() => [])).find((name) => name.endsWith(".part"));
				return part ? Bun.file(`${folder}/${part}`).size : 0;
			},
			{ intervals: [10], timeout: 5000 },
		)
		.toBeGreaterThan(0);
	releaseSave();
	return paused.evaluate(async ({ reader, first, exporting, ...tile }) => {
		const chunks = [first];
		for (;;) {
			const next = await reader.read();
			if (next.done) break;
			chunks.push(next.value);
		}
		return {
			...(await exporting),
			readAtPreview: first.byteLength,
			originalBytes: new Blob(chunks).size,
			...tile,
		};
	});
}

test("on /gallery, a held 80 MiB download never blocks an 8K one, and a second 8K download waits for the first link", async ({
	page,
	browserName,
}) => {
	test.setTimeout(420_000);
	page.setDefaultTimeout(60_000);
	const png67 = await bound("png67");
	const encodedBound = await bound("encodedBound");
	const large = await bytesOf(png67);
	const provider = galleryProvider();
	const releaseSave = Promise.withResolvers<void>();
	let saveBytesSent = 0;
	const unit = await rssUnit();
	let studio: Awaited<ReturnType<typeof openStudio>> | undefined;
	try {
		provider.fixtures.env.BUN_OPTIONS += " --preload ./tests/fixtures/gallery-export-overlap.ts";
		const dir = await createOwnerDirectory();
		const clip = await savedClip(dir);
		studio = await openStudio(page, provider, true, dir);
		const { origin } = studio;
		provider.deliver({ bytes: large });
		const jobs = [await queueKling8K(page, origin)];
		await library(page, origin, jobs[0], "Saved", 120_000);

		// Hold the second automatic Save one MiB short through the first original's thumbnail.
		provider.deliver({
			bytes: large,
			beforeLast(sent) {
				saveBytesSent = sent;
				return releaseSave.promise;
			},
		});
		jobs.push(await queueKling8K(page, origin));
		await expect.poll(() => saveBytesSent, { timeout: 60_000 }).toBe(256 * MiB);
		await page.goto(`${origin}/gallery`);
		await expect(page.locator(`a[href="/gallery/${jobs[0]}"] img`)).toHaveAttribute(
			"src",
			/^blob:/,
		);
		const detail = await page.context().newPage();
		await detail.goto(origin + clip);
		await expect(detail.getByRole("button", { name: "Load video" })).toBeVisible();

		// Start playback while the export is copying and Save is verifying. Keep the
		// poster upload behind the first sharp operation so only Save can trip the probe.
		const probe = `${dir}/copy-at-verify`;
		const endpoint = `${origin}${clip}/poster`;
		let posterStatus: number | undefined;
		detail.on("response", (response) => {
			if (response.url() === endpoint) posterStatus = response.status();
		});
		await detail.route(endpoint, async (route) => {
			await expect.poll(() => Bun.file(probe).exists(), { timeout: 15_000 }).toBe(true);
			await route.continue();
		});
		const [{ path, ...overlap }, decoding] = await Promise.all([
			mixedRead(page, jobs[0], dir, releaseSave.resolve),
			releaseSave.promise.then(async () => {
				const player = await loadSavedVideo(detail);
				await expect(player).toHaveAttribute("src", `${clip}/playback`);
				if (!(await playsH264(player))) {
					await expect(
						detail.getByText("This browser can't play this video.", { exact: false }),
					).toBeVisible();
					return false;
				}
				await player.evaluate(async (video: HTMLVideoElement) => {
					video.muted = true;
					await video.play();
				});
				await expect.poll(() => posterStatus, { timeout: 15_000 }).toBe(204);
				return true;
			}),
		]);
		expect(await fileIdentity(path)).toEqual(expected(png67));
		const exportAtVerify = Number(await readFile(probe, "utf8"));
		expect(exportAtVerify).toBeGreaterThan(0);
		expect(exportAtVerify).toBeLessThan(png67.size);
		expect(overlap.readAtPreview).toBeGreaterThan(0);
		expect(overlap.readAtPreview).toBeLessThan(png67.size);
		expect(overlap.originalBytes).toBe(png67.size);
		expect(overlap.tileBytes).toBeLessThanOrEqual(256 * 1024);
		expect(overlap.type).toBe("image/webp");
		expect(overlap.dimensions).toEqual([640, 480]);
		await library(page, origin, jobs[1], "Saved", 120_000);
		const browserPeaksMiB = browserName === "webkit" ? null : await recordBrowserMemory();
		if (browserPeaksMiB) expect(browserPeaksMiB.length).toBeGreaterThan(0);
		expect(provider.transfers()).toBe(2);
		await detail.close();

		provider.deliver({ bytes: await bytesOf(encodedBound) });
		const standard = await queueSeedream(page, origin);
		await library(page, origin, standard, "Saved", 60_000);
		await restartOffline(studio, provider);
		const serverPeakBytes = await readPeak(studio.dir, unit);
		expect(serverPeakBytes).toBeGreaterThan(0);
		expect(serverPeakBytes).toBeLessThanOrEqual(rssCeilingsMiB.combined * MiB);
		const report = JSON.stringify({
			browserName,
			saveBytesSent,
			posterCaptured: decoding,
			exportBytes: png67.size,
			exportAtVerify,
			...overlap,
			serverPeakBytes,
			browserPeaksMiB,
		});
		test.info().annotations.push({ type: "Gallery 8K mixed", description: report });
		console.log("Gallery 8K mixed", report);

		await page.clock.install();
		const held = await holdDownloads(page, origin, jobs.length + 1);
		const link = (jobId: string) =>
			page.getByRole("link", { name: `Download image ${jobId.slice(0, 8)}` });
		/** Click `jobId`'s link, let its read finish and wait for the browser's download. */
		const finish = async (jobId: string) => {
			const saved = page.waitForEvent("download");
			await expect.poll(() => held.at(-1)?.path).toBe(`/gallery/${jobId}/media`);
			held.at(-1)?.release();
			await (await saved).path();
			await expect(link(jobId)).not.toHaveAttribute("aria-busy");
		};
		// The 80 MiB link is held for a minute after its click.
		await link(standard).click();
		await finish(standard);
		await page.clock.fastForward(30_000);
		// 80 + 257 MiB is the whole 337 MiB share: the first 8K download reads at once.
		await link(jobs[0]).click();
		await finish(jobs[0]);
		// A second 8K download is past the share while the first 8K link is held.
		const reading = held.length;
		await link(jobs[1]).click();
		await expect(link(jobs[1])).toHaveAttribute("aria-busy", "true");
		await expect(page.getByText("Preparing download…")).toHaveCount(1);
		// The 80 MiB link's revocation is not enough room.
		await page.clock.fastForward(30_001);
		await page.waitForTimeout(1_000);
		expect(held).toHaveLength(reading);
		await expect(page.getByText("Preparing download…")).toHaveCount(1);
		// The first 8K link's is.
		await page.clock.fastForward(30_000);
		await expect.poll(() => held.length).toBe(reading + 1);
		await finish(jobs[1]);
		expect(studio.outbound).toEqual([]);
	} finally {
		releaseSave.resolve();
		await cleanup(studio, provider);
	}
});
