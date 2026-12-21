import { existsSync } from "node:fs";
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, type Page, type Response } from "@playwright/test";
import { pictureWaitMs } from "../../src/lib/components/gallery/playability";
import { seedanceOperation } from "../../src/lib/shared/media-catalog/registry";
import { videoDefaults } from "../../src/lib/shared/video-studio/seedance";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { seedanceProvider } from "../fixtures/seedance-provider";
import { afterFileType, box, h264Aac, undecodableH264Aac } from "../fixtures/video/mp4-boxes";
import { seedanceShape } from "../fixtures/video/real-clips";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import {
	checkOfflinePlayback,
	checkViewerFit,
	framesShown,
	loadSavedVideo,
	noteShown,
	playAfterSeek,
	playerState,
	playsH264,
	startPlayback,
	watchNote,
} from "./saved-video-playback";
import { test } from "./studio-test";

test("video-only key reviews once, saves one video and reopens its original bytes offline", async ({
	page,
	browser,
}) => {
	test.setTimeout(100_000);
	const directory = await createOwnerDirectory();
	// A clip laid out like Seedance output: C2PA box, media first and AAC priming.
	const bytes = seedanceShape();
	const prompt = "A blue clock rotates slowly.";
	const draft = { ...videoDefaults, prompt, aspect_ratio: "9:16", duration: 20 };
	let posts = 0;
	const fixture = startProviderFixtures(
		seedanceProvider(bytes, async (request) => {
			posts++;
			const body = await request.json();
			const business = body.client_business_id;
			expect(request.headers.get("authorization")).toBe(`Bearer ${providerFixtureKeys.restricted}`);
			expect(request.method).toBe("POST");
			expect(body).toEqual({
				...draft,
				client_business_id: expect.stringMatching(/^siluet-[0-9a-f-]{14}4[0-9a-f-]{21}$/),
				model: "seedance-2-5",
				video_operation: "generate",
				output_format: "mp4",
				return_last_frame: false,
				disable_nsfw: false,
			});
			return business;
		}),
	);
	const release = await mkdtemp(join(tmpdir(), "siluet-video-release-"));
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		await cp("build", join(release, "build"), { recursive: true });
		await mkdir(join(release, "scripts"));
		await copyFile("scripts/start.ts", join(release, "scripts/start.ts"));
		await copyFile("package.json", join(release, "package.json"));
		await symlink(resolve("node_modules"), join(release, "node_modules"));
		// The release ships no video specimen or native tool.
		expect(existsSync(join(release, "build/server/qualification.mp4"))).toBe(false);
		server = await startStudio(directory, "0", false, fixture.env, release);
		const { origin, port } = server.origin;
		await expect.poll(server.token).not.toBe("");
		const post = (path: string, data: unknown, from = origin) =>
			ownerRequest(page).post(origin + path, { data, headers: { origin: from } });
		const input = {
			draft,
			operationKey: seedanceOperation.key,
			count: 1,
			retryLimit: 0,
			acceptTerms: false,
		};
		await claimOwner(page, server, crypto.randomUUID());
		const other = await browser.newContext();
		try {
			for (const path of ["/video/review", "/video/queue"]) {
				expect(
					(await other.request.post(origin + path, { data: input, headers: { origin } })).status(),
				).toBe(401);
				expect((await post(path, input, "http://localhost:4444")).status()).toBe(403);
			}
			await connectProvider(page, origin, "toapis", providerFixtureKeys.restricted);
			expect((await (await post("/video/review", input)).json()).blockers.join(" ")).toContain(
				"Check ToAPIs model access.",
			);
			await page.goto(`${origin}/settings/providers/toapis/models`);
			await page.getByRole("button", { name: "Check again: video models" }).press("Enter");
			await expect(page.getByText(/ToAPIs listed seedance-2-5 for this key/)).toHaveCount(1);
			await expect(
				page.getByRole("status").filter({ hasText: /ToAPIs listed seedance-2-5 for this key/ }),
			).toBeVisible();
			await page.goto(`${origin}/video`);
			await page.route("**/video/review", (route) => route.continue());
			const reviewedClaim = async (response: Response) => {
				const review = await response.json();
				expect(review.blockers).toEqual([]);
				const editor = response.request().postDataJSON().batch;
				return {
					...input,
					token: review.token,
					acceptTerms: true,
					batch: { ...editor, terms: review.batch.terms, acceptUploadCost: false },
				};
			};
			let click: Awaited<ReturnType<typeof reviewedClaim>> | undefined;
			for (const width of [1100, 320]) {
				await page.setViewportSize({ width, height: 800 });
				const promptField = page.getByRole("textbox", { name: "Prompt" });
				await promptField.fill(prompt);
				await promptField.press("Tab");
				const landscape = page.getByRole("radio", { name: "16:9", exact: true });
				if (width === 320) await page.keyboard.press("ArrowLeft");
				await expect(landscape).toBeFocused();
				await page.keyboard.press("ArrowRight");
				await expect(page.getByRole("radio", { name: "9:16", exact: true })).toBeChecked();
				await expect(page.getByText("Framing · 9:16")).toBeVisible();
				const duration = page.getByRole("combobox", { name: "Duration (seconds)" });
				if (width === 1100) {
					await expect(duration).toHaveValue("5");
					await expect(duration.getByRole("option")).toHaveCount(27);
					await duration.selectOption("20");
				}
				const reviewed = page.waitForResponse((r) => new URL(r.url()).pathname === "/video/review");
				await page.getByRole("button", { name: "Review request" }).press("Enter");
				click = await reviewedClaim(await reviewed);
				await expect(
					page.getByText(/^20 seconds.*estimated token deposit.*actual token usage/),
				).toBeVisible();
				await expect(page.getByText("1 potentially billable submission")).toBeVisible();
				await expect(page.getByText(/MP4 files up to 30 seconds, the provider's/)).toBeVisible();
				expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
					true,
				);
			}

			if (!click) throw new Error("Review was unavailable.");
			expect((await post("/video/queue", { ...click, acceptTerms: false })).status()).toBe(400);
			expect(
				(
					await post("/video/queue", { ...click, draft: { ...draft, prompt: "replacement" } })
				).status(),
			).toBe(400);
			expect(
				(await post("/video/queue", { ...click, draft: { ...draft, duration: 21 } })).status(),
			).toBe(400);
			const button = page.getByRole("button", { name: "Queue 1 request" });
			await expect(button).toBeDisabled();
			const acceptance = page.getByRole("checkbox", { name: /I accept/ });
			await acceptance.press("Space");
			await expect(button).toBeEnabled();
			// A Check again elsewhere makes this Review stale: Queue sends nothing to ToAPIs and the
			// page shows the fresh Review's access line, with its consent cleared.
			expect((await post("/providers/inventory", { scope: "video" })).status()).toBe(200);
			const sent = fixture.requests.length;
			const refused = page.waitForResponse((r) => new URL(r.url()).pathname === "/video/queue");
			await button.press("Enter");
			expect((await refused).status()).toBe(409);
			await expect(
				page.getByText("The terms changed. Check the updated Review before queuing."),
			).toBeVisible();
			await expect(page.getByText(/^ToAPIs listed seedance-2-5 for this key at /)).toBeVisible();
			expect(fixture.requests.length).toBe(sent);
			expect(posts).toBe(0);
			await expect(acceptance).not.toBeChecked();
			await expect(button).toBeDisabled();
			await acceptance.press("Space");
			await expect(button).toBeEnabled();
			const replacement = page.waitForResponse(
				(r) => new URL(r.url()).pathname === "/video/review",
			);
			await page.getByRole("button", { name: "Review request" }).press("Enter");
			const nextReview = await reviewedClaim(await replacement);
			expect(nextReview.token).not.toBe(click.token);
			click = nextReview;
			await expect(acceptance).not.toBeChecked();
			await expect(button).toBeDisabled();
			await acceptance.press("Space");
			const response = page.waitForResponse((r) => new URL(r.url()).pathname === "/video/queue");
			const [duplicate] = await Promise.all([post("/video/queue", click), button.press("Enter")]);
			const { jobId } = await (await response).json();
			expect(await duplicate.json()).toEqual({ jobId });
			expect(posts).toBe(1);
			await viewQueuedJob(page, jobId);
			await expect(page.getByText("Completed", { exact: true })).toBeVisible({ timeout: 25000 });
			// Siluet saves the clip without a click.
			await expect(page.getByRole("button", { name: "Save to Gallery" })).toHaveCount(0);
			await page.getByRole("link", { name: "Open saved video" }).click({ timeout: 20000 });
			const path = `/gallery/${jobId}`;
			const media = `${origin + path}/media`;
			// The viewer and the Gallery tile download the original clip under the short job id.
			const name = `siluet-video-${jobId.slice(0, 8)}.mp4`;
			for (const link of [
				() => page.getByRole("link", { name: "Download video" }),
				() => page.getByRole("link", { name: `Download video ${jobId.slice(0, 8)}` }),
			]) {
				const [file] = await Promise.all([page.waitForEvent("download"), link().press("Enter")]);
				expect(file.suggestedFilename()).toBe(name);
				expect(await readFile(await file.path())).toEqual(bytes);
				await page.goto(`${origin}/gallery`);
			}
			const before = fixture.requests.length;
			await server.stop();
			server = await startStudio(directory, port, false, fixture.env, release);
			await ownerRequest(page).post(`${origin}/settings/providers/toapis?/remove`, {
				headers: { origin, accept: "text/html" },
				form: { provider: "toapis" },
			});
			expect(await (await post("/video/queue", click)).json()).toEqual({ jobId });
			await page.goto(origin + path);
			const video = await loadSavedVideo(page);
			await expect(video).toBeVisible();
			await checkOfflinePlayback(page, video);
			// The saved clip's own headers keep it sandboxed and unframeable.
			const inline = await ownerRequest(page).get(media);
			expect(inline.headers()).toMatchObject({
				"content-type": "video/mp4",
				"cross-origin-resource-policy": "same-origin",
				"x-frame-options": "DENY",
				"x-content-type-options": "nosniff",
				"referrer-policy": "same-origin",
				"content-security-policy":
					"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; media-src 'self'; sandbox allow-same-origin",
			});
			// Opened on its own, a media link carries no bearer and gets nothing.
			expect((await page.goto(media))?.status()).toBe(401);
			await page.goto(origin + path);
			expect(await (await ownerRequest(page).get(`${media}?download=1`)).body()).toEqual(bytes);
			const head = await ownerRequest(page).head(media, { headers: { range: "bytes=0-1" } });
			expect(head.status()).toBe(200);
			expect(head.headers()["content-length"]).toBe(String(bytes.length));
			for (const [range, start, end] of [
				["bytes=3-9", 3, 9],
				["bytes=32-", 32, bytes.length - 1],
				["bytes=-9", bytes.length - 9, bytes.length - 1],
			] as const) {
				const response = await ownerRequest(page).get(media, { headers: { range } });
				expect(response.status()).toBe(206);
				expect(response.headers()["content-range"]).toBe(`bytes ${start}-${end}/${bytes.length}`);
				expect(await response.body()).toEqual(bytes.subarray(start, end + 1));
			}
			expect(
				(
					await ownerRequest(page).get(media, { headers: { range: `bytes=${bytes.length}-` } })
				).status(),
			).toBe(416);
			for (const headers of [
				{ range: "bytes=1-2,5-7" },
				{ range: "seconds=2-" },
				{ "if-range": '"other"', range: "bytes=0-1" },
			] as Record<string, string>[])
				expect((await ownerRequest(page).get(media, { headers })).status()).toBe(200);
			for (const headers of [
				{ origin: "http://127.0.0.1:9999" },
				{ "sec-fetch-site": "same-site" },
			] as Record<string, string>[])
				expect((await ownerRequest(page).get(media, { headers })).status()).toBe(403);
			expect((await other.request.head(media, { maxRedirects: 0 })).status()).toBe(401);
			await page.getByRole("link", { name: "Remove from Gallery" }).press("Enter");
			await page.getByRole("button", { name: "Remove from Gallery" }).press("Enter");
			await expect(page).toHaveURL(`${origin}/gallery`);
			expect((await ownerRequest(page).get(media)).status()).toBe(404);
			expect((await page.goto(media))?.status()).toBe(401);
			await page.goto(`${origin}/gallery`);
			expect(fixture.requests.length).toBe(before);
			expect(server.diagnostics()).not.toContain("secret-result");
		} finally {
			await other.close();
		}
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(release, { recursive: true, force: true });
	}
});

/**
 * Save `bytes` as a finished Seedance job and open its Gallery viewer, with the status beside
 * the player watched from before playback.
 */
async function openSavedClip(page: Page, directory: string, bytes: Buffer) {
	const fixture = startProviderFixtures(
		seedanceProvider(bytes, async (request) => (await request.json()).client_business_id),
	);
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	const close = async () => {
		await server?.stop();
		fixture.stop();
	};
	try {
		server = await startStudio(directory, "0", false, fixture.env);
		const { origin } = server.origin;
		await expect.poll(server.token).not.toBe("");
		await claimOwner(page, server, crypto.randomUUID());
		await connectProvider(page, origin, "toapis", providerFixtureKeys.restricted);
		await page.goto(`${origin}/settings/providers/toapis/models`);
		await page.getByRole("button", { name: "Check again: video models" }).click();
		await expect(page.getByText(/ToAPIs listed seedance-2-5 for this key/)).toBeVisible();
		const input = {
			draft: { ...videoDefaults, prompt: "A red ball bounces." },
			operationKey: seedanceOperation.key,
			count: 1,
			retryLimit: 0,
		};
		const post = (path: string, data: unknown) =>
			ownerRequest(page).post(origin + path, { data, headers: { origin } });
		const review = await (await post("/video/review", { ...input, acceptTerms: false })).json();
		expect(review.blockers).toEqual([]);
		const { jobId } = await (
			await post("/video/queue", { ...input, token: review.token, acceptTerms: true })
		).json();
		await page.goto(`${origin}/jobs/${jobId}`);
		await expect(page.getByText("Completed", { exact: true })).toBeVisible({ timeout: 25000 });
		await page.getByRole("link", { name: "Open saved video" }).click({ timeout: 20000 });
		const video = await loadSavedVideo(page);
		// This journey covers the worker-backed native player.
		await expect(video).toHaveAttribute("src", /^\/gallery\/[\w-]+\/playback$/);
		await watchNote(video);
		return { origin, video, close };
	} catch (error) {
		await close();
		throw error;
	}
}

// Hold this tab's authenticated range just before it reaches the server.
async function holdVideoRead(page: Page) {
	await page.addInitScript(() => {
		const browser: Window = window;
		const native = browser.fetch;
		browser.fetch = async (input, init) => {
			const url = new URL(input instanceof Request ? input.url : String(input), location.href);
			if (url.pathname.endsWith("/media") && new Headers(init?.headers).has("range")) {
				const state = document.documentElement.dataset;
				state.videoRead = "waiting";
				await new Promise<void>((resolve, reject) => {
					window.addEventListener("release-video", () => resolve(), { once: true });
					init?.signal?.addEventListener(
						"abort",
						() => {
							state.videoRead = "aborted";
							reject(init?.signal?.reason);
						},
						{ once: true },
					);
				});
				browser.fetch = native;
			}
			return native(input, init);
		};
	});
}

for (const [width, height, file] of [
	[96, 64, "h264-aac.mp4"],
	[1080, 1920, "text-frames/1080x1920-24.mp4"],
] as const) {
	test(`Gallery fits a ${width} × ${height} video while the first read is pending`, async ({
		page,
	}) => {
		test.setTimeout(60_000);
		const directory = await createOwnerDirectory();
		let opened: Awaited<ReturnType<typeof openSavedClip>> | undefined;
		try {
			const bytes = await readFile(`tests/fixtures/video/${file}`);
			await holdVideoRead(page);
			opened = await openSavedClip(page, directory, bytes);
			const { video } = opened;
			await expect(page.locator("html")).toHaveAttribute("data-video-read", "waiting");
			expect(await video.evaluate((v: HTMLVideoElement) => v.readyState)).toBe(0);
			await checkViewerFit(page, video, [width, height]);
			await page.evaluate(() => window.dispatchEvent(new Event("release-video")));
			if (await playsH264(video)) {
				await expect
					.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState))
					.toBeGreaterThan(0);
				await checkViewerFit(page, video);
			}
		} finally {
			await opened?.close();
			await rm(directory, { recursive: true, force: true });
		}
	});
}

test("Gallery says when this browser cannot play a saved clip and keeps Download", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	const bytes = undecodableH264Aac();
	let opened: Awaited<ReturnType<typeof openSavedClip>> | undefined;
	try {
		opened = await openSavedClip(page, directory, bytes);
		const { origin, video } = opened;
		const note = page.getByRole("status").filter({
			hasText: "This browser can't play this video. Download it to open it in another player.",
		});
		await startPlayback(video);
		// WebKit on macOS plays the sound and raises no error: the note follows a frameless wait.
		await expect(note)
			.toBeVisible({ timeout: pictureWaitMs + 5000 })
			.catch(async (error) => {
				throw new Error(`${error.message}\nVideo element: ${await playerState(video)}`);
			});
		const download = page.getByRole("link", { name: "Download video" });
		await expect(download).toBeVisible();
		const media = await ownerRequest(page).get(origin + (await download.getAttribute("href")));
		expect(await media.body()).toEqual(bytes);
	} finally {
		await opened?.close();
		await rm(directory, { recursive: true, force: true });
	}
});

// The control for the journey above: in the same engine, the same clip with its parameter sets
// intact shows its picture to the end and Gallery never says it cannot play. No keyboard, so it
// also runs in macOS WebKit.
test("Gallery plays a saved clip this browser decodes to its end with no note", async ({
	browserName,
	page,
}) => {
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	let opened: Awaited<ReturnType<typeof openSavedClip>> | undefined;
	try {
		opened = await openSavedClip(page, directory, h264Aac());
		const { video } = opened;
		// Playwright's Linux Firefox has no H.264 decoder; the journey above covers that note.
		const capable = await playsH264(video);
		if (browserName === "webkit") expect(capable).toBe(true);
		else test.skip(!capable, "This engine decodes no H.264.");
		await startPlayback(video);
		await expect
			.poll(() => video.evaluate((v: HTMLVideoElement) => v.ended), { timeout: 20_000 })
			.toBe(true)
			.catch(async (error) => {
				throw new Error(`${error.message}\nVideo element: ${await playerState(video)}`);
			});
		// Gallery defers its end-of-clip judgement across a rendering turn; let two pass.
		await page.evaluate(
			() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
		);
		const state = await playerState(video);
		expect(await framesShown(video), state).toBeGreaterThan(0);
		expect(await noteShown(video), state).toBe(false);
	} finally {
		await opened?.close();
		await rm(directory, { recursive: true, force: true });
	}
});

// A native player may probe just the first two bytes before requesting a window.
function expectInitialRange(range: string, size: number) {
	expect(range).toMatch(/^bytes=0-\d+$/);
	expect(Number(range.slice("bytes=0-".length))).toBeLessThan(Math.min(size, 1024 * 1024));
}

test("Gallery private video ranges stay with the requesting tab and survive reload", async ({
	page,
}) => {
	test.setTimeout(80000);
	const directory = await createOwnerDirectory();
	// Move the video beyond the first two windows, preserving playable sample offsets.
	const bytes = afterFileType(h264Aac(), box("free", Buffer.alloc(2 * 1024 * 1024)));
	const revisions = new Set<string>();
	const windows = (tab: Page) => {
		const reads: string[] = [];
		tab.on("request", (request) => {
			if (new URL(request.url()).pathname.endsWith("/media")) {
				reads.push(request.headers().range ?? "whole");
				revisions.add(request.headers()["x-siluet-revision"]);
			}
		});
		return reads;
	};
	const reads = windows(page);
	const other = await page.context().newPage();
	const sibling = windows(other);
	const service = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: () =>
			new Response("<!doctype html><video></video>", { headers: { "Content-Type": "text/html" } }),
	});
	let opened: Awaited<ReturnType<typeof openSavedClip>> | undefined;
	try {
		opened = await openSavedClip(page, directory, bytes);
		const { video } = opened;
		const url = page.url();
		const path = new URL(url).pathname;
		await expect(video).toHaveAttribute("src", `${path}/playback`);
		if (await playsH264(video)) {
			await expect
				.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState))
				.toBeGreaterThan(0);
			await playAfterSeek(video, 0.5);
		} else {
			await expect(
				page.getByText("This browser can't play this video.", { exact: false }),
			).toBeVisible();
			await expect(page.getByRole("link", { name: "Download video" })).toBeVisible();
		}
		expectInitialRange(reads[0], bytes.length);
		expect(reads.some((range) => range.endsWith(`-${bytes.length - 1}`))).toBe(true);
		for (const range of reads) {
			const [start, end] = range.slice(6).split("-").map(Number);
			expect(end - start + 1).toBeLessThanOrEqual(1024 * 1024);
		}
		expect(await page.evaluate(() => caches.keys())).toEqual([]);
		const seen = reads.length;
		// The same host on another port cannot make the owner fetch for its video.
		await other.goto(service.url.href);
		expect(
			await other.locator("video").evaluate(
				(v: HTMLVideoElement, src) =>
					new Promise((resolve) => {
						v.onerror = () => resolve("refused");
						v.onloadedmetadata = () => resolve("played");
						v.src = src;
					}),
				`${url}/playback`,
			),
		).toBe("refused");
		expect(sibling).toEqual([]);
		await other.goto(url);
		await loadSavedVideo(other);
		await expect.poll(() => sibling.length).toBeGreaterThan(0);
		expectInitialRange(sibling[0], bytes.length);
		expect(reads).toHaveLength(seen);
		await page.reload();
		await loadSavedVideo(page);
		await expect.poll(() => reads.length).toBeGreaterThan(seen);
		expectInitialRange(reads[seen], bytes.length);
		// An unavailable worker still leaves local, bounded playback and the exact original.
		await other.addInitScript(() =>
			Object.defineProperty(navigator, "serviceWorker", { value: undefined }),
		);
		await other.reload();
		await expect(other.getByRole("link", { name: "Download video", exact: true })).toBeVisible();
		await other.getByRole("button", { name: "Export on this machine" }).click();
		await expect(other.getByText(/^Exported to /)).toBeVisible();
		expect(sibling).not.toContain("whole");
		await expect(other.locator("video")).toHaveCount(0);
		await expect(await loadSavedVideo(other)).toHaveAttribute("src", /^blob:/);
		expect(sibling.at(-1)).toBe("whole");
		// Native seeks, reloads and the no-worker fallback all refer to the displayed revision.
		expect([...revisions]).toEqual([expect.stringMatching(/^[a-f0-9]{64}$/)]);
		const download = other.waitForEvent("download");
		await other.getByRole("link", { name: "Download video" }).click();
		expect((await readFile(await (await download).path())).equals(bytes)).toBe(true);
		await other.goto(opened.origin);
		await other.getByRole("button", { name: "Sign out" }).click();
		await expect(page).toHaveURL(/\/sign-in/);
		await expect(page.getByLabel("Saved video playback")).toHaveCount(0);
	} finally {
		service.stop(true);
		await other.close();
		await opened?.close();
		await rm(directory, { recursive: true, force: true });
	}
});

test("Gallery private video ranges abort on leave and never retry a removed original", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	const other = await page.context().newPage();
	let opened: Awaited<ReturnType<typeof openSavedClip>> | undefined;
	try {
		opened = await openSavedClip(page, directory, h264Aac());
		await holdVideoRead(other);
		const html = other.locator("html");
		const held = async () => {
			await other.goto(page.url());
			await loadSavedVideo(other);
			await expect(html).toHaveAttribute("data-video-read", "waiting");
		};
		await held();
		await other.evaluate(() =>
			dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })),
		);
		await expect(html).toHaveAttribute("data-video-read", "aborted");
		await other.evaluate(() =>
			dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
		);
		await expect(other.getByRole("button", { name: "Load video", exact: true })).toBeVisible();
		await held();
		await other.getByRole("link", { name: "Back to Gallery" }).click();
		await expect(html).toHaveAttribute("data-video-read", "aborted");
		await held();
		await page.getByRole("link", { name: "Remove from Gallery" }).click();
		await page.getByRole("button", { name: "Remove from Gallery" }).click();
		await expect(page).toHaveURL(`${opened.origin}/gallery`);
		const sent: string[] = [];
		other.on("request", (request) => {
			if (new URL(request.url()).pathname.endsWith("/media"))
				sent.push(request.headers().range ?? "whole");
		});
		await other.evaluate(() => window.dispatchEvent(new Event("release-video")));
		await expect(
			other.getByText("The saved video could not be opened here.", { exact: false }),
		).toBeVisible();
		expect(sent).toHaveLength(1);
		expectInitialRange(sent[0], h264Aac().length);
	} finally {
		await other.close();
		await opened?.close();
		await rm(directory, { recursive: true, force: true });
	}
});
