import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { h3Token, tokenFormat } from "../../src/lib/server/services/queue/review-signature";
import { h3MaxOperation } from "../../src/lib/shared/media-catalog/registry";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { writeReviewPricing } from "../fixtures/review-pricing";
import {
	h3Acknowledgement,
	h3Finished,
	h3Rate,
	h3ResultUrl,
	h3Task,
} from "../fixtures/video/poyo-h3";
import { h3MaxShape } from "../fixtures/video/real-clips";
import { startStudio } from "./built-studio";
import { checkVideoDownload } from "./gallery-video-download";
import { claimOwner, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import {
	checkViewerFit,
	framesShown,
	loadSavedVideo,
	noteShown,
	playAfterSeek,
	playerState,
	seekThenPlay,
	startPlayback,
	watchNote,
} from "./saved-video-playback";
import { test } from "./studio-test";

type Studio = Awaited<ReturnType<typeof startStudio>>;
/** The Review's status line; the composer has its own for a frame change. */
const reviewStatus = (page: Page) =>
	page.getByRole("region", { name: "Review", exact: true }).getByRole("status");
const prompt = "Waves move past a painted pier.";
const h3Draft = { prompt, duration: 5, resolution: "768p", aspect_ratio: "16:9" };
const h3WidescreenDraft = { prompt, duration: 5, resolution: "1080p", aspect_ratio: "21:9" };
const h3WidescreenDisclosure =
	"Poyo.ai reports a 2,200 × 942 widescreen clip at 1080p. Gallery can save that size. A different clip above Gallery’s ordinary frame limits can still incur a charge and stays with Poyo.ai.";
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const h3Input = {
	draft: h3Draft,
	operationKey: h3MaxOperation.key,
	count: 1,
	retryLimit: 0,
	acceptTerms: false,
};

async function signInWithPoyo(page: Page, server: Studio, password = crypto.randomUUID()) {
	const { origin } = server.origin;
	await expect.poll(server.token).not.toBe("");
	await claimOwner(page, server, password);
	const response = await ownerRequest(page).post(`${origin}/settings/providers/poyo?/connect`, {
		headers: { origin, accept: "text/html" },
		form: { provider: "poyo", key: providerFixtureKeys.poyo },
	});
	expect(response.ok()).toBe(true);
	return password;
}

function poyoFixtures(bytes: Uint8Array<ArrayBuffer>, counts: { posts: number }, draft = h3Draft) {
	return startProviderFixtures(async (request, path) => {
		if (path === "/poyo/submit") {
			counts.posts++;
			expect(request.method).toBe("POST");
			expect(request.headers.get("authorization")).toBe(`Bearer ${providerFixtureKeys.poyo}`);
			expect(await request.json()).toEqual({
				model: "h3-max",
				input: { ...draft, enable_safety_checker: false },
			});
			return h3Acknowledgement();
		}
		if (path === `/poyo/status/${h3Task}`) return h3Finished();
		if (path === "/media/video") {
			expect(request.headers.has("authorization")).toBe(false);
			expect(request.headers.has("cookie")).toBe(false);
			return new Response(bytes);
		}
		return null;
	});
}

test("model switch keeps prompt, clears consent, and a Poyo-only owner saves one H3 clip for offline playback", async ({
	page,
	browser,
}) => {
	test.setTimeout(120_000);
	const directory = await createOwnerDirectory();
	const cache = await createOwnerDirectory();
	// A clip laid out like H3 Max output, with its C2PA box.
	const bytes = h3MaxShape();
	const counts = { posts: 0 };
	const fixture = poyoFixtures(bytes, counts);
	let server: Studio | undefined;
	try {
		await writeReviewPricing(cache, 0, undefined, { "h3-max": h3Rate });
		const env = { ...fixture.env, XDG_CACHE_HOME: cache };
		server = await startStudio(directory, "0", false, env);
		const { origin, port } = server.origin;
		await signInWithPoyo(page, server);
		const post = (path: string, data: unknown, from = origin) =>
			ownerRequest(page).post(origin + path, { data, headers: { origin: from } });
		const other = await browser.newContext();
		try {
			for (const path of ["/video/review", "/video/queue"]) {
				expect(
					(
						await other.request.post(origin + path, { data: h3Input, headers: { origin } })
					).status(),
				).toBe(401);
				expect((await post(path, h3Input, "http://localhost:4444")).status()).toBe(403);
			}
		} finally {
			await other.close();
		}

		await page.setViewportSize({ width: 320, height: 800 });
		await page.goto(`${origin}/video`);
		const picker = page.getByLabel("Video model and provider");
		// ToAPIs MiniMax-H3-Max queues text-to-video on its container check (rule 3), so it lists
		// under the ToAPIs Queue group, not as an unavailable route.
		await expect(picker.locator("option", { hasText: "H3 Max · ToAPIs" })).toHaveCount(0);
		const toapisMax = picker
			.locator('optgroup[label="ToAPIs video · Queue"]')
			.locator('option[value="toapis:MiniMax-H3-Max"]');
		await expect(toapisMax).toBeEnabled();
		await expect(toapisMax).toHaveText("MiniMax-H3-Max · MP4");
		const promptField = page.getByRole("textbox", { name: "Prompt" });
		await promptField.fill(prompt);
		await page.getByLabel("Duration (seconds)").selectOption("4");
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		await expect(page.getByText("Connect a readable ToAPIs model key in Settings.")).toBeVisible();
		await page.getByRole("checkbox", { name: /I accept/ }).check();
		await picker.selectOption("h3-max");
		await expect(page.getByRole("heading", { name: "H3 Max · Poyo.ai" })).toBeVisible();
		await expect(promptField).toHaveValue(prompt);
		await expect(page.getByLabel("Duration (seconds)")).toHaveValue("5");
		await expect(page.getByRole("combobox", { name: "Resolution" })).toHaveValue("1080p");
		// 1080p has no published rate; this journey quotes and queues 768p.
		await page.getByRole("combobox", { name: "Resolution" }).selectOption("768p");
		await expect(page.getByText("Generate audio")).toHaveCount(0);
		await expect(page.getByRole("checkbox", { name: /I accept/ })).toHaveCount(0);
		await expect(page.getByRole("button", { name: "Queue 1 request" })).toHaveCount(0);

		// Keyboard selection of the framing guide.
		await promptField.press("Tab");
		await expect(page.getByRole("radio", { name: "16:9", exact: true })).toBeFocused();
		await page.keyboard.press("ArrowLeft");
		await page.keyboard.press("ArrowRight");
		await expect(page.getByRole("radio", { name: "16:9", exact: true })).toBeChecked();
		await expect(page.getByText("Framing · 16:9")).toBeVisible();

		await page.route("**/video/review", (route) => route.continue(), { times: 1 });
		const first = page.waitForResponse((r) => new URL(r.url()).pathname === "/video/review");
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		const response = await first;
		const reviewed = await response.json();
		const batch = {
			...response.request().postDataJSON().batch,
			terms: reviewed.batch.terms,
			acceptUploadCost: false,
		};
		expect(reviewed.preview).toEqual({
			model: "h3-max",
			input: { ...h3Draft, enable_safety_checker: false },
		});
		await expect(page.getByText(/Estimated 80 Poyo\.ai credits/)).toBeVisible();
		await expect(page.getByRole("link", { name: /Public catalog, 2026-/ })).toBeVisible();
		await expect(page.getByText("1 potentially billable submission")).toBeVisible();
		expect(reviewed.token).toMatch(h3Token);
		const notice = reviewed.disclosures.at(-1);
		expect(notice).toContain("512 MiB for the original");
		await expect(page.getByRole("region", { name: "Review", exact: true })).toContainText(notice);
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
			true,
		);
		const queue = page.getByRole("button", { name: "Queue 1 request" });
		const acceptance = page.getByRole("checkbox", {
			name: "I accept the estimate and Gallery Save limitations.",
		});
		await expect(queue).toBeDisabled();
		// A known quote with the Save disclosure unaccepted sends nothing.
		expect(
			(
				await post("/video/queue", { ...h3Input, batch, token: reviewed.token, acceptTerms: false })
			).status(),
		).toBe(400);
		expect(counts.posts).toBe(0);
		expect(reviewed.blockers).toEqual([]);
		await acceptance.press("Space");
		await expect(queue).toBeEnabled();
		const again = page.waitForResponse((r) => new URL(r.url()).pathname === "/video/review");
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		const { token } = await (await again).json();
		await expect(acceptance).not.toBeChecked();
		await expect(queue).toBeDisabled();
		await acceptance.press("Space");

		// An interrupted Queue response keeps the reviewed token. Retrying it sends nothing new.
		const clicks: string[] = [];
		await page.route("**/video/queue", async (route) => {
			clicks.push(route.request().postDataJSON().token);
			if (clicks.length === 1) {
				expect((await route.fetch()).status()).toBe(200);
				await route.abort("failed");
			} else await route.continue();
		});
		await queue.press("Enter");
		await expect(page.getByText(/Queue response was interrupted/)).toBeVisible();
		await expect(acceptance).toBeChecked();
		await page.getByRole("button", { name: "Retry the interrupted request" }).press("Enter");
		await viewQueuedJob(page);
		expect(clicks).toEqual([token, token]);
		expect(counts.posts).toBe(1);

		const article = page.getByRole("article");
		await expect(article.getByText("Completed", { exact: true })).toBeVisible({ timeout: 25_000 });
		await expect(article.getByText(/78 Poyo\.ai credits/)).toBeVisible();
		// Automatic publication replaces the Save click.
		await expect(article.getByRole("button", { name: "Save to Gallery" })).toHaveCount(0);
		const open = article.getByRole("link", { name: "Open saved video" });
		await expect(open).toBeVisible({ timeout: 20_000 });
		await expect(article.locator("[data-library]")).toHaveText("Saved");
		await open.press("Enter");
		await expect(page).toHaveURL(/\/gallery\/[0-9a-f-]+$/);
		const path = new URL(page.url()).pathname;
		await server.stop();
		server = await startStudio(directory, port, false, env);
		await ownerRequest(page).post(`${origin}/settings/providers/poyo?/remove`, {
			headers: { origin, accept: "text/html" },
			form: { provider: "poyo" },
		});
		const requests = fixture.requests.length;
		await page.goto(origin + path);
		const video = await loadSavedVideo(page);
		await expect(video).toBeVisible();
		if (browser.browserType().name() === "webkit") {
			// WebKit's native player does not seek on ArrowRight.
			await expect
				.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState))
				.toBeGreaterThan(0);
			await playAfterSeek(video, 0.5);
			await startPlayback(video);
			await expect
				.poll(() => video.evaluate((v: HTMLVideoElement) => v.ended), { timeout: 15_000 })
				.toBe(true);
			expect(await noteShown(video)).toBe(false);
		} else await seekThenPlay(page, video);
		expect(
			await (await ownerRequest(page).get(`${origin + path}/media?download=1`)).body(),
		).toEqual(bytes);
		await page.getByRole("link", { name: "Remove from Gallery" }).press("Enter");
		await page.getByRole("button", { name: "Remove from Gallery" }).press("Enter");
		await expect(page).toHaveURL(`${origin}/gallery`);
		expect(fixture.requests).toHaveLength(requests);
		expect(fixture.requests.some((r) => r.path.startsWith("/toapis"))).toBe(false);
		expect(counts.posts).toBe(1);
		expect(server.diagnostics()).not.toContain(new URL(h3ResultUrl).search);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(cache, { recursive: true, force: true });
	}
});

test("H3 Max 1080p 21:9 saves a widescreen clip, reopens offline and downloads identical bytes", async ({
	page,
}) => {
	test.setTimeout(120_000);
	page.setDefaultTimeout(30_000);
	const bytes = new Uint8Array(await readFile("tests/fixtures/video/h3-max-widescreen.mp4"));
	const directory = await createOwnerDirectory();
	const cache = await createOwnerDirectory();
	const counts = { posts: 0 };
	const fixture = poyoFixtures(bytes, counts, h3WidescreenDraft);
	let server: Studio | undefined;
	let providerStopped = false;
	try {
		await writeReviewPricing(cache, 0);
		const env = { ...fixture.env, XDG_CACHE_HOME: cache };
		server = await startStudio(directory, "0", false, env);
		const { origin, port } = server.origin;
		await signInWithPoyo(page, server);
		await page.goto(`${origin}/video?model=h3-max`);
		await expect(page.getByRole("combobox", { name: "Resolution" })).toHaveValue("1080p");
		await page.getByRole("radio", { name: "21:9", exact: true }).check();
		await page.getByRole("textbox", { name: "Prompt" }).fill(prompt);
		const reviewed = page.waitForResponse(
			(response) => new URL(response.url()).pathname === "/video/review",
		);
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		const review = await (await reviewed).json();
		expect(review.preview).toEqual({
			model: "h3-max",
			input: { ...h3WidescreenDraft, enable_safety_checker: false },
		});
		expect(review.token).toMatch(tokenFormat);
		expect(review.disclosures).toContain(h3WidescreenDisclosure);
		await expect(page.getByText(h3WidescreenDisclosure, { exact: true })).toBeVisible();
		const queue = page.getByRole("button", { name: "Queue 1 request" });
		await expect(queue).toBeDisabled();
		await page
			.getByRole("checkbox", { name: "I accept the unknown price and Gallery Save limitations." })
			.check();
		await queue.press("Enter");
		await viewQueuedJob(page);
		const article = page.getByRole("article");
		await expect(article).toHaveCount(1);
		await expect(article.getByText(/^Create video · Created/)).toBeVisible();
		await expect(article.getByText("Completed", { exact: true })).toBeVisible({ timeout: 25_000 });
		expect(counts.posts).toBe(1);
		expect(fixture.requests.filter(({ path }) => path.startsWith("/poyo/status/"))).toContainEqual({
			path: `/poyo/status/${h3Task}`,
			method: "GET",
			key: providerFixtureKeys.poyo,
		});
		const open = article.getByRole("link", { name: "Open saved video" });
		await expect(open).toBeVisible({ timeout: 20_000 });
		const galleryPath = await open.getAttribute("href");
		if (!galleryPath) throw new Error("Jobs did not link to the saved video.");
		await expect(article.locator("[data-library]")).toHaveText("Saved");
		expect(fixture.requests.filter(({ path }) => path === "/media/video")).toHaveLength(1);

		await server.stop();
		await fixture.stop();
		providerStopped = true;
		server = await startStudio(directory, port, false, env);
		const mediaResponse = page.waitForResponse(
			(response) => new URL(response.url()).pathname === `${galleryPath}/media`,
		);
		await page.goto(origin + galleryPath);
		const video = await loadSavedVideo(page);
		const media = await mediaResponse;
		expect(media.status()).toBe(206);
		expect(media.headers()["content-range"]).toBe(`bytes 0-${bytes.length - 1}/${bytes.length}`);
		expect(media.headers()["x-siluet-length"]).toBe(String(bytes.length));
		expect(await media.body()).toEqual(Buffer.from(bytes));
		const details = page.locator("p").filter({ has: page.locator("time") });
		await expect(details).toContainText("MP4 · 5.00 seconds · 2200 × 942");
		await expect(video).toHaveAttribute("src", /^\/gallery\/[\w-]+\/playback$/);
		// Probe the fixture’s High Profile, level 4.0 AVC stream.
		const decodes = await video.evaluate(
			(element: HTMLVideoElement) => element.canPlayType('video/mp4; codecs="avc1.640028"') !== "",
		);
		const fallback = page.getByText("This browser can't play this video.", { exact: false });
		if (decodes) {
			await expect
				.poll(() =>
					video.evaluate((element: HTMLVideoElement) => [element.videoWidth, element.videoHeight]),
				)
				.toEqual([2200, 942]);
			await checkViewerFit(page, video);
			await watchNote(video);
			await startPlayback(video);
			await expect
				.poll(() => video.evaluate((element: HTMLVideoElement) => element.ended), {
					timeout: 15_000,
				})
				.toBe(true);
			await page.evaluate(
				() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
			);
			const state = await playerState(video);
			expect(await framesShown(video), state).toBeGreaterThan(0);
			expect(await noteShown(video), state).toBe(false);
			await expect(fallback).toBeHidden();
		} else {
			await startPlayback(video);
			await expect(fallback).toBeVisible();
		}
		const download = page.waitForEvent("download");
		await page.getByRole("link", { name: "Download video", exact: true }).press("Enter");
		const downloaded = await readFile(await (await download).path());
		expect(downloaded.length).toBe(bytes.length);
		expect(sha256(downloaded)).toBe(sha256(bytes));

		const endpoint = `${origin}${galleryPath}/media`;
		const client = ownerRequest(page);
		const range = await client.get(endpoint, { headers: { range: "bytes=32-257" } });
		expect(range.status()).toBe(206);
		expect(range.headers()["content-range"]).toBe(`bytes 32-257/${bytes.length}`);
		expect(range.headers()["x-siluet-length"]).toBe("226");
		expect(await range.body()).toEqual(Buffer.from(bytes.subarray(32, 258)));
		const head = await client.head(endpoint);
		expect(head.status()).toBe(200);
		expect(head.headers()["content-length"]).toBe(String(bytes.length));
		expect(head.headers()["x-siluet-length"]).toBeUndefined();
		expect(await head.body()).toHaveLength(0);
		const unsatisfiable = await client.get(endpoint, {
			headers: { range: `bytes=${bytes.length}-` },
		});
		expect(unsatisfiable.status()).toBe(416);
		expect(unsatisfiable.headers()["content-range"]).toBe(`bytes */${bytes.length}`);
		expect(unsatisfiable.headers()["content-length"]).toBe("0");
		expect(unsatisfiable.headers()["x-siluet-length"]).toBeUndefined();
		expect(await unsatisfiable.body()).toHaveLength(0);

		await checkVideoDownload(page, origin, galleryPath, bytes);
		expect(counts.posts).toBe(1);
	} finally {
		await server?.stop();
		if (!providerStopped) await fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(cache, { recursive: true, force: true });
	}
});

test("video Queue and Retry explain shutdown, and a lost response still replays the same token after the rates expire", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	const cache = await createOwnerDirectory();
	const counts = { posts: 0 };
	const fixture = poyoFixtures(new Uint8Array(0), counts);
	let server: Studio | undefined;
	try {
		const rates = await writeReviewPricing(cache, 0, undefined, { "h3-max": h3Rate });
		await page.clock.install({ time: new Date(rates.observedMs + 60_000) });
		server = await startStudio(directory, "0", false, { ...fixture.env, XDG_CACHE_HOME: cache });
		const { origin } = server.origin;
		await signInWithPoyo(page, server);
		await page.goto(`${origin}/video?model=h3-max`);
		// H3 Max opens at 1080p (G16), which has no published rate; this test quotes 768p.
		await page.getByRole("combobox", { name: "Resolution" }).selectOption("768p");
		await page.getByRole("textbox", { name: "Prompt" }).fill(prompt);
		const review = page.getByRole("button", { name: "Review request" });
		const consent = page.getByRole("checkbox", { name: /I accept/ });
		await review.press("Enter");
		await consent.check();
		const clicks: string[] = [];
		await page.route("**/video/queue", async (route) => {
			clicks.push(route.request().postData() ?? "");
			if (clicks.length === 1 || clicks.length === 3) {
				await route.fulfill({ status: 503, json: { error: "closing" } });
			} else if (clicks.length === 2) {
				expect((await route.fetch()).status()).toBe(200);
				await route.abort("failed");
			} else await route.continue();
		});
		const queue = page.getByRole("button", { name: "Queue 1 request" });
		const retry = page.getByRole("button", { name: "Retry the interrupted request" });
		await queue.press("Enter");
		await expect(
			page.getByText("Siluet is shutting down · nothing sent. Review again after it restarts."),
		).toBeVisible();
		await expect(retry).toHaveCount(0);
		expect(counts.posts).toBe(0);

		const reviewed = page.waitForResponse((r) => new URL(r.url()).pathname === "/video/review");
		await review.press("Enter");
		const { token, quote } = await (await reviewed).json();
		await consent.check();
		await queue.press("Enter");
		await expect(page.getByText(/Queue response was interrupted/)).toBeVisible();
		await page.clock.fastForward(Date.parse(quote.expiresAt) - rates.observedMs);
		// The pending retry, not a fresh Review, is the safe next step.
		await expect(reviewStatus(page)).toHaveText(
			"The reviewed rates expired. Retry the interrupted request or check Jobs before reviewing again.",
		);
		await expect(queue).toHaveCount(0);
		await page.getByRole("textbox", { name: "Prompt" }).fill("A later edit.");
		await retry.press("Enter");
		await expect(
			page.getByText(
				"Siluet is shutting down · this Retry sent nothing. Check Jobs after it restarts, or Retry then.",
			),
		).toBeVisible();
		await expect(retry).toBeEnabled();
		await retry.press("Enter");
		await viewQueuedJob(page);
		expect(clicks).toHaveLength(4);
		expect(clicks.slice(1)).toEqual([clicks[1], clicks[1], clicks[1]]);
		expect(JSON.parse(clicks[1])).toMatchObject({ token, draft: { prompt } });
		expect(counts.posts).toBe(1);
		await expect(page.getByRole("article")).toHaveCount(1);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(cache, { recursive: true, force: true });
	}
});

test("a retry refused for a changed signing key drops the request and keeps only a newer Review", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	const cache = await createOwnerDirectory();
	const counts = { posts: 0 };
	const fixture = poyoFixtures(new Uint8Array(0), counts);
	const refused = "Nothing was sent. Restart Siluet.";
	let server: Studio | undefined;
	try {
		await writeReviewPricing(cache, 0, undefined, { "h3-max": h3Rate });
		server = await startStudio(directory, "0", false, { ...fixture.env, XDG_CACHE_HOME: cache });
		await signInWithPoyo(page, server);
		await page.goto(`${server.origin.origin}/video?model=h3-max`);
		// H3 Max opens at 1080p (G16), which has no published rate; this test quotes 768p.
		await page.getByRole("combobox", { name: "Resolution" }).selectOption("768p");
		const promptField = page.getByRole("textbox", { name: "Prompt" });
		const review = page.getByRole("button", { name: "Review request" });
		const consent = page.getByRole("checkbox", { name: /I accept/ });
		const queue = page.getByRole("button", { name: "Queue 1 request" });
		const retry = page.getByRole("button", { name: "Retry the interrupted request" });
		let lost = true;
		await page.route("**/video/queue", (route) => {
			lost = !lost;
			return lost
				? route.fulfill({ status: 503, json: { error: "signing-key", refused } })
				: route.abort("failed");
		});
		for (const newer of [false, true]) {
			await promptField.fill(prompt);
			await review.press("Enter");
			await consent.check();
			await queue.press("Enter");
			await expect(page.getByText(/Queue response was interrupted/)).toBeVisible();
			if (newer) {
				await promptField.fill("A newer request.");
				await review.press("Enter");
				await expect(page.getByText("Request reviewed.")).toBeVisible();
				await consent.check();
			}
			await retry.press("Enter");
			await expect(reviewStatus(page)).toHaveText(refused);
			await expect(retry).toHaveCount(0);
			if (newer) await expect(queue).toBeEnabled();
			else await expect(queue).toHaveCount(0);
		}
		await expect(consent).toBeChecked();
		expect(counts.posts).toBe(0);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(cache, { recursive: true, force: true });
	}
});

test("a refused retry of a request that never arrived keeps the newer Review", async ({ page }) => {
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	const cache = await createOwnerDirectory();
	const counts = { posts: 0 };
	const fixture = poyoFixtures(new Uint8Array(0), counts);
	let server: Studio | undefined;
	try {
		await writeReviewPricing(cache, 0, undefined, { "h3-max": h3Rate });
		server = await startStudio(directory, "0", false, { ...fixture.env, XDG_CACHE_HOME: cache });
		const { origin } = server.origin;
		await signInWithPoyo(page, server);
		await page.goto(`${origin}/video?model=h3-max`);
		// H3 Max opens at 1080p (G16), which has no published rate; this test quotes 768p.
		await page.getByRole("combobox", { name: "Resolution" }).selectOption("768p");
		const promptField = page.getByRole("textbox", { name: "Prompt" });
		await promptField.fill(prompt);
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		await page.getByRole("checkbox", { name: /I accept/ }).check();
		let dropped = false;
		await page.route("**/video/queue", async (route) => {
			if (dropped) return route.continue();
			dropped = true;
			// The request never reaches the server, so its token is never claimed.
			await route.abort("failed");
		});
		await page.getByRole("button", { name: "Queue 1 request" }).press("Enter");
		await expect(page.getByText(/Queue response was interrupted/)).toBeVisible();
		// The H3 rate disappears, so the unclaimed token is stale and a new Review is unpriced.
		await writeReviewPricing(cache, 0);
		await promptField.fill("A newer request.");
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		await expect(page.getByText("Request reviewed.")).toBeVisible();
		const consent = page.getByRole("checkbox", { name: /I accept/ });
		await consent.check();
		await page.getByRole("button", { name: "Retry the interrupted request" }).press("Enter");
		await expect(reviewStatus(page)).toHaveText(
			"The interrupted request was never queued. Nothing was sent.",
		);
		await expect(page.getByRole("button", { name: "Retry the interrupted request" })).toHaveCount(
			0,
		);
		await expect(page.getByRole("button", { name: "Queue 1 request" })).toBeEnabled();
		await expect(consent).toBeChecked();
		expect(counts.posts).toBe(0);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(cache, { recursive: true, force: true });
	}
});

test("a refused retry of the displayed Review clears it, and an unauthenticated retry stays pending", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	const cache = await createOwnerDirectory();
	const counts = { posts: 0 };
	const fixture = poyoFixtures(new Uint8Array(0), counts);
	let server: Studio | undefined;
	try {
		await writeReviewPricing(cache, 0, undefined, { "h3-max": h3Rate });
		server = await startStudio(directory, "0", false, { ...fixture.env, XDG_CACHE_HOME: cache });
		const { origin } = server.origin;
		await signInWithPoyo(page, server);
		await page.goto(`${origin}/video?model=h3-max`);
		// H3 Max opens at 1080p (G16), which has no published rate; this test quotes 768p.
		await page.getByRole("combobox", { name: "Resolution" }).selectOption("768p");
		await page.getByRole("textbox", { name: "Prompt" }).fill(prompt);
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		await page.getByRole("checkbox", { name: /I accept/ }).check();
		let dropped = false;
		await page.route("**/video/queue", async (route) => {
			if (dropped) return route.continue();
			dropped = true;
			await route.abort("failed");
		});
		await page.getByRole("button", { name: "Queue 1 request" }).press("Enter");
		await expect(page.getByText(/Queue response was interrupted/)).toBeVisible();
		const retry = page.getByRole("button", { name: "Retry the interrupted request" });
		// A refusal before the Queue service runs cannot say whether the token was claimed.
		await page.route("**/video/queue", (route) =>
			route.fulfill({
				status: 401,
				contentType: "application/json",
				body: JSON.stringify({ error: "unauthorized" }),
			}),
		);
		await retry.press("Enter");
		await expect(reviewStatus(page)).toHaveText(
			"The retry could not be confirmed. Sign in again if needed, then check Jobs before queuing.",
		);
		await expect(retry).toBeVisible();
		await page.unroute("**/video/queue");
		// The withdrawn rate makes the unclaimed token stale; it is the displayed Review's token.
		await writeReviewPricing(cache, 0);
		await retry.press("Enter");
		await expect(reviewStatus(page)).toHaveText(
			"The interrupted request was never queued. Nothing was sent. Review the request again before queuing.",
		);
		await expect(retry).toHaveCount(0);
		await expect(page.getByRole("button", { name: "Queue 1 request" })).toHaveCount(0);
		expect(counts.posts).toBe(0);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(cache, { recursive: true, force: true });
	}
});

test("an unknown H3 price needs consent naming it, and a Security change clears the H3 draft", async ({
	page,
	context,
}) => {
	test.setTimeout(60_000);
	const { TOTP } = await import("otpauth");
	const directory = await createOwnerDirectory();
	const cache = await createOwnerDirectory();
	const counts = { posts: 0 };
	const fixture = poyoFixtures(new Uint8Array(0), counts);
	let server: Studio | undefined;
	try {
		// The bundle prices h3-max, so a fresher cached feed without it keeps the price unknown.
		await writeReviewPricing(cache, 0);
		server = await startStudio(directory, "0", false, { ...fixture.env, XDG_CACHE_HOME: cache });
		const { origin } = server.origin;
		const password = await signInWithPoyo(page, server);
		await page.goto(`${origin}/video?model=h3-max`);
		await expect(page.getByRole("heading", { name: "H3 Max · Poyo.ai" })).toBeVisible();
		const promptField = page.getByRole("textbox", { name: "Prompt" });
		await promptField.fill(prompt);
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		await expect(page.getByText(/Total unknown\. No local rate/)).toBeVisible();
		const consent = page.getByRole("checkbox", {
			name: "I accept the unknown price and Gallery Save limitations.",
		});
		await consent.check();
		expect(counts.posts).toBe(0);

		const security = await context.newPage();
		try {
			await security.goto(`${origin}/settings/security`);
			await security.getByLabel("Current password").fill(password);
			await security.getByRole("button", { name: "Set up authenticator" }).click();
			const seed = await security.locator("section code").first().textContent();
			if (!seed) throw new Error("Missing manual setup.");
			await security
				.getByLabel("New authenticator code")
				.fill(new TOTP({ secret: seed }).generate());
			await security.getByRole("button", { name: "Confirm authenticator" }).click();
			await expect(security.getByRole("dialog").locator("li")).toHaveCount(10);
		} finally {
			await security.close();
		}
		await expect(promptField).toHaveValue("");
		await expect(consent).toHaveCount(0);
		await expect(page).toHaveURL(`${origin}/video?model=h3-max`);
		await expect(page.getByRole("heading", { name: "H3 Max · Poyo.ai" })).toBeVisible();
		expect(counts.posts).toBe(0);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(cache, { recursive: true, force: true });
	}
});

test("H3 Max opens at 1080p and 16:9, its unknown 1080p price needs consent, and its frames start at 768p", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	const cache = await createOwnerDirectory();
	const counts = { posts: 0 };
	const fixture = poyoFixtures(new Uint8Array(0), counts);
	let server: Studio | undefined;
	try {
		// Poyo.ai publishes H3 Max rates for 480p and 768p only.
		await writeReviewPricing(cache, 0, undefined, { "h3-max": h3Rate });
		server = await startStudio(directory, "0", false, { ...fixture.env, XDG_CACHE_HOME: cache });
		const { origin } = server.origin;
		await signInWithPoyo(page, server);
		await page.goto(`${origin}/video?model=h3-max`);
		await expect(page.getByRole("combobox", { name: "Resolution" })).toHaveValue("1080p");
		await expect(page.getByRole("radio", { name: "16:9", exact: true })).toBeChecked();
		await expect(page.getByRole("radio", { name: "21:9", exact: true })).toBeEnabled();
		for (const ratio of ["4:3", "3:4"])
			await expect(page.getByRole("radio", { name: ratio, exact: true })).toBeEnabled();
		await page.getByRole("textbox", { name: "Prompt" }).fill(prompt);
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		await expect(page.getByText(/Total unknown\./)).toBeVisible();
		await expect(
			page.getByRole("checkbox", {
				name: "I accept the unknown price and Gallery Save limitations.",
			}),
		).toBeVisible();
		// A derived H3 Max frame key starts at 768p: 1080p is held for frames.
		await page.getByRole("radio", { name: "Animate a still" }).check();
		await expect(page.getByRole("combobox", { name: "Resolution" })).toHaveValue("768p");
		expect(counts.posts).toBe(0);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(cache, { recursive: true, force: true });
	}
});

test("Switching from ToAPIs Seedance at 720p to H3 Max at 1080p keeps 3:4", async ({ page }) => {
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	const fixture = poyoFixtures(new Uint8Array(0), { posts: 0 });
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, fixture.env);
		await signInWithPoyo(page, server);
		await page.goto(`${server.origin.origin}/video`);
		await expect(page.getByRole("combobox", { name: "Resolution" })).toHaveValue("720p");
		await page.getByRole("radio", { name: "3:4", exact: true }).check();
		await page.getByLabel("Video model and provider").selectOption("h3-max");
		await expect(page.getByRole("combobox", { name: "Resolution" })).toHaveValue("1080p");
		await expect(page.getByRole("radio", { name: "3:4", exact: true })).toBeChecked();
		await expect(page.getByText(/^Aspect ratio changed from/)).toHaveCount(0);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
	}
});
