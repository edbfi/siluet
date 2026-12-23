import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { release, version } from "node:os";
import { join } from "node:path";
import { type Browser, expect, type Page } from "@playwright/test";
import { writeBundledPricing } from "../fixtures/derived-pricing";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { addC2PrefixSei, c2Hevc } from "../fixtures/video/c2-hevc";
import { writeC2Measurement } from "../fixtures/video/c2-measurement";
import { afterFileType, c2paBox } from "../fixtures/video/mp4-boxes";
import { fileIdentity } from "../fixtures/video/text-frame-mp4";
import { startStudio } from "./built-studio";
import { c2Composer, c2Prompt } from "./c2-composer";
import { c2Build, c2Provider, checkC2Claim, queueC2 } from "./c2-studio";
import { claimOwner, connectProvider, ownerRequest, signedInPage } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { loadSavedVideo, playAfterSeek } from "./saved-video-playback";
import { test } from "./studio-test";
import { originalVideo } from "./text-frame-original";

const heldBuild = process.env.SILUET_C2_BUILD;
test.skip(!heldBuild, "Run prepare-c2-build.ts first.");
// Exercise both fallback paths independently of the host's HEVC decoders.
const fallback = process.env.SILUET_C2_FALLBACK === "1";
if (fallback)
	test.use({
		launchOptions: {
			firefoxUserPrefs: { "media.mp4.enabled": false, "media.ffmpeg.enabled": false },
		},
	});
type Probe = {
	localOnly?: boolean;
	answers: string[];
	sources: string[];
	errors: number;
	revoked: string[];
};
type Viewer = Window & { probe: Probe };
async function observePlayback(page: Page, positive: boolean) {
	return page.addInitScript((positive) => {
		const probe: Probe = { answers: [], sources: [], errors: 0, revoked: [] };
		Object.assign(window, { probe });
		// The forced-positive probe also exercises blob revocation in the bounded fallback.
		if (positive) Object.defineProperty(navigator, "serviceWorker", { value: undefined });
		const original = HTMLMediaElement.prototype.canPlayType;
		HTMLMediaElement.prototype.canPlayType = function (type) {
			if (!type.includes("hvc1.2.")) return original.call(this, type);
			const answer = positive ? "probably" : original.call(this, type);
			probe.answers.push(answer);
			return answer;
		};
		const revoke = URL.revokeObjectURL.bind(URL);
		URL.revokeObjectURL = (url) => {
			probe.revoked.push(url);
			revoke(url);
		};
		document.addEventListener(
			"loadstart",
			(event) => {
				if (event.target instanceof HTMLVideoElement) {
					probe.sources.push(event.target.src);
					probe.localOnly = event.target.hasAttribute("disableremoteplayback");
				}
			},
			true,
		);
		document.addEventListener(
			"error",
			(event) => {
				if (event.target instanceof HTMLVideoElement) probe.errors++;
			},
			true,
		);
	}, positive);
}

async function playback(page: Page, nativeRequired: boolean, positive: boolean, seconds: number) {
	const video = await loadSavedVideo(page);
	const state = () => page.evaluate(() => (window as unknown as Viewer).probe);
	await expect.poll(async () => (await state()).answers.length).toBe(1);
	const [answer] = (await state()).answers;
	if (nativeRequired) expect(answer).not.toBe("");
	if (positive || !answer) {
		await expect(
			page.getByRole("status").filter({ hasText: "This browser can't play this video." }),
		).toBeVisible();
		await expect(video).toHaveCount(0);
		const observed = await state();
		expect(observed.errors).toBe(positive ? 1 : 0);
		expect(observed.sources).toEqual(positive ? [expect.stringMatching(/^blob:/)] : []);
		expect(observed.revoked).toEqual(observed.sources);
		if (positive) expect(observed.localOnly).toBe(true);
		return false;
	}
	await expect(video).toHaveAttribute("src", /^\/gallery\/[\w-]+\/playback$/);
	await expect(video).toHaveAttribute("disableremoteplayback", "");
	await expect
		.poll(() => video.evaluate((v: HTMLVideoElement) => [v.videoWidth, v.videoHeight]))
		.toEqual([1920, 1080]);
	expect(await video.evaluate((v: HTMLVideoElement) => v.duration)).toBeCloseTo(seconds, 1);
	const target = seconds - 2;
	await playAfterSeek(video, target);
	return true;
}

for (const seconds of [4, 30]) {
	test(`C2 four-array Main 10 original stays local through automatic Save, key removal and restart at ${seconds} seconds`, async ({
		page,
		browser,
		browserName,
	}) => {
		await checkOriginal(page, browser, browserName, seconds);
	});
}

async function checkOriginal(page: Page, browser: Browser, browserName: string, seconds: number) {
	test.skip(
		fallback && (browserName !== "firefox" || process.platform !== "linux"),
		"Linux Firefox fallback only.",
	);
	test.setTimeout(90000);
	const scratch = await createOwnerDirectory("siluet-c2-");
	const directory = join(scratch, "studio");
	const path = join(scratch, "clip.mp4");
	const fixture = c2Provider(path);
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		await mkdir(directory, { mode: 0o700 });
		if (seconds === 30) await writeC2Measurement(path, "playable");
		else await writeFile(path, afterFileType(addC2PrefixSei(c2Hevc()), c2paBox(128)));
		const identity = await fileIdentity(path);
		const env = { ...fixture.env, XDG_CACHE_HOME: join(scratch, "cache") };
		await writeBundledPricing(env.XDG_CACHE_HOME);
		server = await startStudio(directory, "0", false, env, c2Build);
		const { origin, port } = server.origin;
		await claimOwner(page, server, crypto.randomUUID());
		await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
		const { id, checkHeldAfterRestart } = await queueC2(page, origin, "delivery");
		fixture.checkSubmission();
		expect(fixture.requests.filter(({ path }) => path === "/media/video")).toEqual([
			{ path: "/media/video", method: "GET", key: null },
		]);
		const saved = join(directory, `gallery-${createHash("sha256").update(id).digest("hex")}`);
		const media = `${origin}/gallery/${id}/media`;
		const external: string[] = [];
		await page.route("https://**", async (route) => {
			external.push(new URL(route.request().url()).hostname);
			await route.abort();
		});
		const local: string[] = [];
		const windows: string[] = [];
		page.on("request", (request) => {
			if (request.url().startsWith(media)) {
				const range = request.headers().range;
				if (range) windows.push(range);
				else local.push(request.url());
			}
		});
		const nativeRequired = process.platform === "darwin" && browserName === "webkit";
		const outbound = fixture.requests.length;
		for (const restarted of [false, true]) {
			if (restarted) {
				const removed = await ownerRequest(page).post(`${origin}/settings/providers/poyo?/remove`, {
					headers: { origin, "x-sveltekit-action": "true" },
					form: { provider: "poyo" },
				});
				expect((await removed.json()).type).toBe("success");
				await server.stop();
				server = undefined;
				fixture.goOffline();
				await checkC2Claim(directory, id);
				server = await startStudio(directory, port, false, env, heldBuild);
			}
			const positive = fallback && restarted;
			const observer = await observePlayback(page, positive);
			await page.goto(`${origin}/gallery`);
			if (restarted) await checkHeldAfterRestart();
			await expect(
				page.getByRole("link", { name: `Download original ${id.slice(0, 8)}` }),
			).toBeVisible();
			const label = "HEVC Main 10 · BT.709 SDR";
			await page.getByRole("link", { name: /Video .+HEVC Main 10/ }).click();
			await expect(page.getByText(label, { exact: false })).toBeVisible();
			const played = await playback(page, nativeRequired, positive, seconds);
			const probe = await page.evaluate(() => (window as unknown as Viewer).probe);
			if (fallback) expect(probe.answers).toEqual([positive ? "probably" : ""]);
			console.log({
				browser: browserName,
				version: browser.version(),
				os: version(),
				release: release(),
				restarted,
				probe: probe.answers,
				played,
				...identity,
			});
			expect(local).toEqual(positive ? [media] : []);
			expect(windows.length > 0).toBe(played);
			const download = page.waitForEvent("download");
			await page.getByRole("link", { name: "Download original", exact: true }).press("Enter");
			const file = await download;
			expect(file.suggestedFilename()).toBe(`siluet-video-${id.slice(0, 8)}.mp4`);
			expect(await fileIdentity(await file.path())).toEqual(identity);
			// Only a deliberate Download can read again after the failed player released its blob.
			expect(local).toEqual(positive ? [media, media] : [media]);
			expect(await fileIdentity(saved)).toEqual(identity);
			const resumed = await signedInPage(page, "resume", "/owner/resume", {}, "key");
			expect(resumed.status).toBe(200);
			await originalVideo(path, media, resumed.body.bearer, origin, identity.bytes);
			expect(fixture.requests).toHaveLength(outbound);
			expect(external).toEqual([]);
			local.length = 0;
			windows.length = 0;
			await observer.dispose();
		}
	} finally {
		await server?.stop();
		await fixture.stop();
		await rm(scratch, { recursive: true, force: true });
	}
}

test("C2 keeps remembered 720p drafts when a fresh draft gains 1080p", async ({ page }) => {
	test.setTimeout(60_000);
	const scratch = await createOwnerDirectory("siluet-c2-drafts-");
	const directory = join(scratch, "studio");
	// Rejected requests persist the original settings for Run again.
	const submissions: string[] = [];
	const provider = startProviderFixtures(async (request, path) => {
		if (path !== "/poyo/submit" || request.method !== "POST") return null;
		submissions.push(await request.text());
		return Response.json({ code: 400, error: { type: "validation_error" } }, { status: 400 });
	});
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		await mkdir(directory, { mode: 0o700 });
		const env = { ...provider.env, XDG_CACHE_HOME: join(scratch, "cache") };
		await writeBundledPricing(env.XDG_CACHE_HOME);
		studio = await startStudio(directory, "0", false, env, heldBuild);
		const { origin, port } = studio.origin;
		await claimOwner(page, studio, crypto.randomUUID());
		await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
		const editor = c2Composer(page);
		const drafts = [
			{ aspect: "21:9", seconds: "4", sound: false },
			{ aspect: "16:9", seconds: "4", sound: false },
			{ aspect: "16:9", seconds: "5", sound: false },
			{ aspect: "16:9", seconds: "4", sound: true },
		];
		const saved = [];
		for (const { aspect, seconds, sound } of drafts) {
			await page.goto(`${origin}/video?model=poyo:seedance-2.5`);
			await editor.blocked("21:9");
			await editor.prompt.fill(c2Prompt);
			if (aspect === "16:9") {
				await editor.ratio(aspect).check();
				await editor.blocked();
				await editor.duration.selectOption(seconds);
				await editor.audio.setChecked(sound);
			}
			await editor.blocked(aspect, seconds, sound);
			const review = await (await editor.requestReview()).json();
			if (aspect === "21:9")
				await expect(editor.review).toContainText("Estimated 252 Poyo.ai credits");
			expect(review.preview.input).toEqual({
				prompt: c2Prompt,
				resolution: "720p",
				aspect_ratio: aspect,
				duration: Number(seconds),
				generate_audio: sound,
			});
			const { jobId } = await (await editor.queue()).json();
			await viewQueuedJob(page, jobId);
			saved.push({ jobId, aspect, seconds, sound, input: review.preview.input });
			await expect(
				page.locator(`#job-${jobId}`).getByRole("link", { name: "Run again" }),
			).toBeVisible();
		}
		await studio.stop();
		studio = undefined;
		expect(provider.requests.filter(({ method }) => method === "POST")).toHaveLength(drafts.length);
		const outbound = provider.requests.length;
		studio = await startStudio(directory, port, false, env, c2Build);
		await page.goto(`${origin}/video?model=poyo:seedance-2.5`);
		await editor.switchOptions();
		await editor.prompt.fill(c2Prompt);
		const restored = await (await editor.requestReview()).json();
		expect(restored.preview.input).toEqual({
			prompt: c2Prompt,
			resolution: "1080p",
			aspect_ratio: "16:9",
			duration: 4,
			generate_audio: false,
		});
		await expect(editor.review).toContainText("Estimated 456 Poyo.ai credits");
		for (const { jobId, aspect, seconds, sound, input } of saved) {
			await page.goto(`${origin}/jobs/${jobId}`);
			await page.locator(`#job-${jobId}`).getByRole("link", { name: "Run again" }).click();
			await expect(editor.prompt).toHaveValue(c2Prompt);
			if (aspect === "16:9" && seconds === "4" && !sound) {
				// This tier could move up, but a remembered choice still wins.
				await editor.settings("720p");
				await expect(editor.tier).toBeEnabled();
			} else await editor.blocked(aspect, seconds, sound);
			const review = await (await editor.requestReview()).json();
			expect(review.preview.input).toEqual(input);
		}
		expect(provider.requests).toHaveLength(outbound);
		if (c2Build) {
			await expect(editor.ratio("auto")).toBeDisabled();
		} else {
			await page.goto(`${origin}/video?model=poyo:seedance-2.5`);
			await editor.settings("1080p");
			await editor.ratio("auto").check();
			await expect(page.locator("[data-option-status]")).toContainText(
				"Resolution changed from 1080p to 720p",
			);
			await editor.blocked("auto");
			await editor.prompt.fill(c2Prompt);
			const autoReview = await (await editor.requestReview()).json();
			const expected = {
				prompt: c2Prompt,
				aspect_ratio: "auto",
				duration: 4,
				generate_audio: false,
				resolution: "720p",
			};
			expect(autoReview.preview.input).toEqual(expected);
			await expect(editor.review).toContainText("1,470 px per edge and 927,408 px");
			await expect(editor.review).toContainText("Estimated 252 Poyo.ai credits");
			const { jobId } = await (await editor.queue()).json();
			await viewQueuedJob(page, jobId);
			await expect.poll(() => submissions.length).toBe(drafts.length + 1);
			expect(submissions.at(-1)).toBe(JSON.stringify({ model: "seedance-2.5", input: expected }));
			await page.locator(`#job-${jobId}`).getByRole("link", { name: "Run again" }).click();
			await editor.blocked("auto");
			await editor.ratio("16:9").check();
			await expect(editor.tier).toBeEnabled();

			// A saved Auto choice cannot restore a withdrawn setting.
			await studio.stop();
			studio = undefined;
			studio = await startStudio(directory, port, false, env, heldBuild);
			await page.goto(`${origin}/jobs/${jobId}`);
			await page.locator(`#job-${jobId}`).getByRole("link", { name: "Run again" }).click();
			await editor.settings("720p", "21:9");
			await expect(editor.ratio("auto")).toBeDisabled();
			await expect(page.getByText("Some options changed back to their defaults.")).toBeVisible();
			expect(submissions).toHaveLength(drafts.length + 1);
		}
	} finally {
		await studio?.stop();
		await provider.stop();
		await rm(scratch, { recursive: true, force: true });
	}
});
