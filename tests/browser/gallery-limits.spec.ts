import { createHash } from "node:crypto";
import { readdir, readFile, rm } from "node:fs/promises";
import { expect, type Locator, type Page } from "@playwright/test";
import {
	galleryStatement,
	largeGalleryStatement,
} from "../../src/lib/shared/image-studio/derived-review";
import { createSeedreamDraft } from "../../src/lib/shared/image-studio/seedream";
import { d4Acknowledgement } from "../../src/lib/shared/media-catalog/filtering";
import {
	type GalleryBounds,
	type GalleryFixture,
	galleryBoundsDirectory,
} from "../fixtures/gallery-bounds";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { claimOwner, ownerRequest } from "./owner-session";
import { test } from "./studio-test";

// G13's raised Gallery limits in the built app (catalog engine spec, "Gallery size limits";
// D5): 20 MP and 80 MiB images save from one transfer, reopen offline, download unchanged and
// stay within the tab's read cap. G13b's 8K profile does the same for Poyo.ai kling-4.0-image's
// 8192² PNG at 257 MiB. Each worker generates the fixtures into a temporary directory before its
// first test here and removes them after its last, so listing or filtering the specs leaves
// nothing behind; they are never committed, and no provider is called.

type Studio = Awaited<ReturnType<typeof startStudio>>;
const MiB = 1024 * 1024;
const fixtures = [
	"png20",
	"flux4k",
	"encodedBound",
	"over20",
	"verification25",
	// G13b's 8K profile.
	"png67",
	"over67",
	"verification84",
	"jpegOver20",
] as const;
let bounds: GalleryBounds<(typeof fixtures)[number]>;
// The directory is registered before generation, so a timed-out beforeAll still removes it.
let fixtureDirectory: Awaited<ReturnType<typeof galleryBoundsDirectory>> | undefined;
test.beforeAll(async () => {
	test.setTimeout(180_000);
	fixtureDirectory = await galleryBoundsDirectory();
	bounds = await fixtureDirectory.generate(fixtures);
});
test.afterAll(async () => {
	test.setTimeout(60_000);
	await fixtureDirectory?.remove();
});
const bytesOf = async (fixture: GalleryFixture) => new Uint8Array(await readFile(fixture.path));
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
/** What a download is checked by: its SHA-256 and length, against the fixture's. */
const identity = (bytes: Uint8Array) => ({ sha256: digest(bytes), size: bytes.length });
const expected = (fixture: GalleryFixture) => ({ sha256: fixture.sha256, size: fixture.size });

/** One job's image: its bytes and type, and for a paced body the milliseconds per MiB. */
type Media = { bytes: Uint8Array<ArrayBuffer>; pace?: number; type?: string };
/**
 * Poyo.ai's submit, status and result link for any number of jobs, each with its own image.
 * A paced body streams 1 MiB at a time with `pace` ms between, under Bun.serve's 10 s idle timeout.
 */
function galleryProvider() {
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
		if (status)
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
		if (path === "/media/image") {
			const image = media.get(new URL(request.url).searchParams.get("job") ?? "");
			if (!image) return new Response(null, { status: 404 });
			const headers = {
				"content-type": image.type ?? "image/png",
				"content-length": String(image.bytes.length),
			};
			if (!image.pace) return new Response(image.bytes, { headers });
			const { pace } = image;
			let offset = 0;
			const body = new ReadableStream<Uint8Array>({
				async pull(controller) {
					if (offset >= image.bytes.length) return controller.close();
					if (offset) await Bun.sleep(pace);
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
async function openStudio(page: Page, provider: ReturnType<typeof galleryProvider>) {
	const dir = await createOwnerDirectory();
	const server = await startStudio(dir, "0", false, provider.fixtures.env);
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
	await expect(page).toHaveURL(/\/jobs/);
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
	await page.waitForURL(/\/jobs#job-/);
	return new URL(page.url()).hash.slice("#job-".length);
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
	const { png20 } = bounds.files;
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
	const { flux4k } = bounds.files;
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
	const { encodedBound } = bounds.files;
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

test("an 80 MiB image arriving at 2 MiB/s, past the old 30 s deadline, saves from one transfer", async ({
	page,
}) => {
	test.setTimeout(240_000);
	page.setDefaultTimeout(30_000);
	const { encodedBound } = bounds.files;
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
 * Count, in the page, the bytes the tab holds as object URLs and the bytes `/media` reads have
 * received but not yet turned into a blob; keep the peak. Count the `/media` responses and the
 * object URLs created and revoked, so the eviction is seen, not inferred. A read the tab has not
 * started taking holds no bytes, so the wrapper reads only when the page does.
 */
type ReadState = {
	held: Map<string, number>;
	streaming: number;
	peak: number;
	responses: number;
	created: number;
	revoked: number;
};
function watchReads() {
	const state: ReadState = {
		held: new Map<string, number>(),
		streaming: 0,
		peak: 0,
		responses: 0,
		created: 0,
		revoked: 0,
	};
	Object.assign(window, { __reads: state });
	const measure = () => {
		const held = [...state.held.values()].reduce((sum, size) => sum + size, 0);
		state.peak = Math.max(state.peak, held + state.streaming);
	};
	const create = URL.createObjectURL.bind(URL);
	const revoke = URL.revokeObjectURL.bind(URL);
	URL.createObjectURL = (object: Blob | MediaSource) => {
		const url = create(object);
		state.created++;
		if (object instanceof Blob) state.held.set(url, object.size);
		measure();
		return url;
	};
	URL.revokeObjectURL = (url: string) => {
		if (state.held.delete(url)) state.revoked++;
		revoke(url);
	};
	const read = window.fetch.bind(window);
	window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const response = await read(input, init);
		const url = new URL(input instanceof Request ? input.url : String(input), location.href);
		if (!url.pathname.endsWith("/media") || !response.body) return response;
		state.responses++;
		let received = 0;
		const end = () => {
			state.streaming -= received;
			received = 0;
		};
		const reader = response.body.getReader();
		const body = new ReadableStream<Uint8Array>(
			{
				async pull(controller) {
					const { done, value } = await reader.read();
					if (done) {
						end();
						controller.close();
						return;
					}
					received += value.byteLength;
					state.streaming += value.byteLength;
					measure();
					controller.enqueue(value);
				},
				cancel(reason) {
					end();
					return reader.cancel(reason);
				},
			},
			{ highWaterMark: 0 },
		);
		return new Response(body, { status: response.status, headers: response.headers });
	}) as typeof fetch;
}

/**
 * Linux Chromium only: the peak resident memory of the browser this worker launched and of every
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
	// The browser's root is the first Chromium process below this worker; below it, every
	// descendant belongs to the browser.
	const walk = async (parent: number, inBrowser: boolean): Promise<void> => {
		for (const pid of await children(parent)) {
			const browser = inBrowser || /chrom|headless/i.test(await proc(`${pid}/comm`));
			const kib = browser && (await proc(`${pid}/status`)).match(/^VmHWM:\s+(\d+) kB$/m)?.[1];
			if (kib) peaks.push(Math.ceil(Number(kib) / 1024));
			await walk(pid, browser);
		}
	};
	await walk(process.pid, false);
	return peaks.sort((a, b) => b - a);
}

test("on /gallery, four 80 MiB images fit the tab's read cap, and three downloads read together while a fourth waits for a read", async ({
	page,
	browserName,
}) => {
	test.setTimeout(300_000);
	page.setDefaultTimeout(30_000);
	const { encodedBound } = bounds.files;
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

		// (a) 320 MiB of tiles against the cap read from the built page: all four fit, so nothing
		// is evicted. Eviction is journey 4's, with three 8K tiles.
		await page.addInitScript(watchReads);
		await page.goto(`${origin}/gallery`);
		const cap = Number(await page.locator("[data-read-cap]").getAttribute("data-read-cap"));
		expect(cap).toBe(594 * MiB);
		const tiles = page.getByRole("list", { name: "Saved media" }).locator("img");
		await expect(tiles).toHaveCount(4);
		const blobs = () =>
			tiles.evaluateAll(
				(images: HTMLImageElement[]) =>
					images.filter((image) => image.src.startsWith("blob:")).length,
			);
		const reads = () =>
			page.evaluate(() => {
				const { held, peak, ...counts } = (window as unknown as { __reads: ReadState }).__reads;
				return { ...counts, held: held.size, peak };
			});
		// All four were read, none gave way or was revoked, nothing is still streaming, and all four
		// tiles hold their blobs. Only then is the peak final.
		await expect
			.poll(
				async () => {
					const { peak: _, ...counts } = await reads();
					return { ...counts, tiles: await blobs() };
				},
				{ timeout: 60_000 },
			)
			.toEqual({ responses: 4, created: 4, revoked: 0, streaming: 0, held: 4, tiles: 4 });
		expect((await reads()).peak).toBeLessThanOrEqual(cap);
		if (browserName === "chromium")
			test.info().annotations.push({
				type: "VmHWM MiB (largest first)",
				description: JSON.stringify(await recordBrowserMemory()),
			});

		// (b) The download reads. Tiles and downloads read the same URL, so every tile read fails
		// first and its tile unmounts; only then do reads hold, and only later requests count.
		let mode: "fail" | "hold" = "fail";
		const held: { path: string; release: () => void }[] = [];
		await page.route(
			(url) => url.pathname.endsWith("/media"),
			async (route) => {
				if (mode === "fail") return route.abort();
				const { promise, resolve } = Promise.withResolvers<void>();
				held.push({ path: new URL(route.request().url()).pathname, release: resolve });
				await promise;
				return route.fallback();
			},
		);
		await page.goto(`${origin}/gallery`);
		await expect(page.getByText("File unavailable")).toHaveCount(4);
		mode = "hold";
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
		for (const fixture of [bounds.files.over20, bounds.files.verification25]) {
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
}) => {
	test.setTimeout(300_000);
	page.setDefaultTimeout(60_000);
	const { png67 } = bounds.files;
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
		const shown = page.waitForResponse(
			(response) => new URL(response.url()).pathname === `${href}/media`,
		);
		await page.goto(origin + href);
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

test("an 8K PNG arriving at 1.5 MiB/s, past the standard profile's 75 s, saves from one transfer", async ({
	page,
	browserName,
}) => {
	test.skip(browserName !== "chromium", "The transfer is the server's; one browser drives it.");
	// About 171 s of transfer, under the 8K profile's 241 s, plus the Studio's setup.
	test.setTimeout(360_000);
	page.setDefaultTimeout(30_000);
	const { png67 } = bounds.files;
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
		const { over67, verification84, jpegOver20 } = bounds.files;
		for (const [fixture, type] of [
			[over67, "image/png"],
			[verification84, "image/png"],
			[jpegOver20, "image/jpeg"],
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

test("on /gallery, two of three 8K tiles fit the 594 MiB cap, a held 80 MiB download never blocks an 8K one, and a second 8K download waits for the first link", async ({
	page,
	browserName,
}) => {
	test.setTimeout(420_000);
	page.setDefaultTimeout(60_000);
	const { png67, encodedBound } = bounds.files;
	const large = await bytesOf(png67);
	const provider = galleryProvider();
	let studio: Awaited<ReturnType<typeof openStudio>> | undefined;
	try {
		studio = await openStudio(page, provider);
		const { origin } = studio;
		const jobs: string[] = [];
		for (let i = 0; i < 3; i++) {
			provider.deliver({ bytes: large });
			const jobId = await queueKling8K(page, origin);
			await library(page, origin, jobId, "Saved", 120_000);
			jobs.push(jobId);
		}

		// (a) Eviction: 771 MiB of 8K tiles against the cap read from the built page. The third
		// tile's read is held until the first two show, so it evicts a shown tile.
		let third: (() => void) | undefined;
		const thirdShown = new Promise<void>((resolve) => {
			third = resolve;
		});
		await page.route(
			(url) => url.pathname === `/gallery/${jobs[2]}/media`,
			async (route) => {
				await thirdShown;
				return route.fallback();
			},
		);
		await page.addInitScript(watchReads);
		await page.goto(`${origin}/gallery`);
		const cap = Number(await page.locator("[data-read-cap]").getAttribute("data-read-cap"));
		expect(cap).toBe(594 * MiB);
		const tiles = page.getByRole("list", { name: "Saved media" }).locator("img");
		await expect(tiles).toHaveCount(3);
		const blobs = () =>
			tiles.evaluateAll(
				(images: HTMLImageElement[]) =>
					images.filter((image) => image.src.startsWith("blob:")).length,
			);
		const reads = () =>
			page.evaluate(() => {
				const { held, peak, ...counts } = (window as unknown as { __reads: ReadState }).__reads;
				return { ...counts, held: held.size, peak };
			});
		await expect.poll(blobs, { timeout: 60_000 }).toBe(2);
		third?.();
		// All three were read, the least recently visible gave way and its URL was revoked,
		// nothing is still streaming, and two tiles hold their blobs. Only then is the peak final.
		await expect
			.poll(
				async () => {
					const { peak: _, ...counts } = await reads();
					return { ...counts, tiles: await blobs() };
				},
				{ timeout: 60_000 },
			)
			.toEqual({ responses: 3, created: 3, revoked: 1, streaming: 0, held: 2, tiles: 2 });
		expect((await reads()).peak).toBeLessThanOrEqual(cap);
		await page.unroute((url) => url.pathname === `/gallery/${jobs[2]}/media`);
		if (browserName === "chromium")
			test.info().annotations.push({
				type: "VmHWM MiB (largest first)",
				description: JSON.stringify(await recordBrowserMemory()),
			});

		// (b) The download share with an 80 MiB standard image beside the 8K ones.
		provider.deliver({ bytes: await bytesOf(encodedBound) });
		const standard = await queueSeedream(page, origin);
		await library(page, origin, standard, "Saved", 60_000);
		// Tiles and downloads read the same URL, so every tile read fails first and its tile
		// unmounts; only then do reads hold, and only later requests count.
		await page.clock.install();
		let mode: "fail" | "hold" = "fail";
		const held: { path: string; release: () => void }[] = [];
		await page.route(
			(url) => url.pathname.endsWith("/media"),
			async (route) => {
				if (mode === "fail") return route.abort();
				const { promise, resolve } = Promise.withResolvers<void>();
				held.push({ path: new URL(route.request().url()).pathname, release: resolve });
				await promise;
				return route.fallback();
			},
		);
		await page.goto(`${origin}/gallery`);
		await expect(page.getByText("File unavailable")).toHaveCount(4);
		mode = "hold";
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
		for (const read of held) read.release();
		expect(studio.outbound).toEqual([]);
	} finally {
		await cleanup(studio, provider);
	}
});
