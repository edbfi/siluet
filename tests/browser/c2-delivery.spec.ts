import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { release, version } from "node:os";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { videoQueueRowFor } from "../../src/lib/server/providers/poyo/video-queue";
import {
	buildDerivedVideoBody,
	createDerivedVideoDraft,
} from "../../src/lib/shared/video-studio/derived-video";
import { writeBundledPricing } from "../fixtures/derived-pricing";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { c2DeliveryRow, c2Key, c2Options, c2Task } from "../fixtures/video/c2-delivery";
import { addC2PrefixSei, c2Hevc } from "../fixtures/video/c2-hevc";
import { afterFileType, c2paBox } from "../fixtures/video/mp4-boxes";
import { fileIdentity } from "../fixtures/video/text-frame-mp4";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest, signedInPage } from "./owner-session";
import { framesShown, noteShown, startPlayback, watchNote } from "./saved-video-playback";
import { test } from "./studio-test";
import { originalVideo } from "./text-frame-original";

const fixtureBuild = process.env.SILUET_C2_BUILD;
test.skip(!fixtureBuild, "Run prepare-c2-build.ts first.");
// Exercise both fallback paths independently of the host's HEVC decoders.
const fallback = process.env.SILUET_C2_FALLBACK === "1";
if (fallback)
	test.use({
		launchOptions: {
			firefoxUserPrefs: { "media.mp4.enabled": false, "media.ffmpeg.enabled": false },
		},
	});
const prompt = "A painted rectangle moves across blue paper.";

async function queue(page: Page, origin: string) {
	const row = c2DeliveryRow();
	const draft = createDerivedVideoDraft(row, prompt);
	expect(draft.options).toEqual(c2Options);
	const payload = { operationKey: c2Key, draft, count: 1, retryLimit: 0, acceptUnknown: false };
	const client = ownerRequest(page);
	const headers = { origin };
	const response = await client.post(`${origin}/video/review`, { headers, data: payload });
	expect(response.status()).toBe(200);
	const review = await response.json();
	expect(review.blockers).toEqual([]);
	expect(review.quote).toMatchObject({ status: "known", perRequest: "456" });
	expect(review.requiresAcknowledgement).toBe(true);
	const accepted = { ...payload, token: review.token, acknowledgeD4: true };
	const submit = (data: typeof accepted) => client.post(`${origin}/video/queue`, { headers, data });
	expect(
		(await submit({ ...accepted, draft: { ...draft, prompt: "Changed after Review" } })).status(),
	).toBe(400);
	const unused = await client.post(`${origin}/video/review`, { headers, data: payload });
	const stale = { ...accepted, token: (await unused.json()).token };
	expect(stale.token).not.toBe(accepted.token);
	const queued = await submit(accepted);
	expect(queued.status()).toBe(200);
	const { jobId } = await queued.json();
	expect(jobId).toMatch(/^[a-f0-9-]{36}$/);
	await page.goto(`${origin}/jobs#job-${jobId}`);
	await expect(page.getByRole("link", { name: "Open saved video" })).toHaveAttribute(
		"href",
		`/gallery/${jobId}`,
		{ timeout: 30000 },
	);
	return {
		id: String(jobId),
		async checkHeldAfterRestart() {
			client.reset();
			expect((await submit(stale)).status()).toBe(409);
			expect(await (await submit(accepted)).json()).toEqual({ jobId });
			expect(
				(await client.post(`${origin}/video/review`, { headers, data: payload })).status(),
			).toBe(400);
			const held = videoQueueRowFor(c2Key);
			if (!held) throw new Error("Missing production Seedance 2.5 row.");
			const ordinary = createDerivedVideoDraft(held, prompt);
			expect(ordinary.options).toEqual({ ...c2Options, resolution: "720p", aspect_ratio: "21:9" });
			const current = await client.post(`${origin}/video/review`, {
				headers,
				data: { ...payload, draft: ordinary },
			});
			expect((await current.json()).quote).toMatchObject({ status: "known", perRequest: "252" });
		},
	};
}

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

async function playback(page: Page, nativeRequired: boolean, positive: boolean) {
	const video = page.getByLabel("Saved video playback");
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
	await expect(video).toHaveAttribute("src", /^blob:/);
	await expect(video).toHaveAttribute("disableremoteplayback", "");
	await expect
		.poll(() => video.evaluate((v: HTMLVideoElement) => [v.videoWidth, v.videoHeight]))
		.toEqual([1920, 1080]);
	await watchNote(video);
	await video.evaluate((v: HTMLVideoElement) => {
		v.addEventListener(
			"seeked",
			() => {
				v.dataset.seeked = "yes";
			},
			{ once: true },
		);
		v.currentTime = 2;
	});
	await expect(video).toHaveAttribute("data-seeked", "yes");
	expect(await video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(2);
	const frames = await framesShown(video);
	await startPlayback(video);
	await expect
		.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
		.toBeGreaterThan(2);
	await expect.poll(() => framesShown(video)).toBeGreaterThan(frames);
	expect(await noteShown(video)).toBe(false);
	await video.evaluate((v: HTMLVideoElement) => v.pause());
	return true;
}

test("C2 four-array Main 10 original stays local through automatic Save, key removal and restart", async ({
	page,
	browser,
	browserName,
}) => {
	test.skip(
		fallback && (browserName !== "firefox" || process.platform !== "linux"),
		"Linux Firefox fallback only.",
	);
	test.setTimeout(90000);
	const scratch = await createOwnerDirectory("siluet-c2-");
	const directory = join(scratch, "studio");
	const path = join(scratch, "clip.mp4");
	const bytes = afterFileType(addC2PrefixSei(c2Hevc()), c2paBox(128));
	const sent: string[] = [];
	let offline = false;
	const fixture = startProviderFixtures(async (request, route) => {
		if (offline) return new Response(null, { status: 503 });
		if (route === "/poyo/submit" && request.method === "POST") {
			sent.push(await request.text());
			return Response.json({ code: 200, data: { task_id: c2Task, status: "not_started" } });
		}
		if (route === `/poyo/status/${c2Task}`)
			return Response.json({
				code: 200,
				data: {
					task_id: c2Task,
					status: "finished",
					credits_amount: 456,
					files: [{ file_type: "video", file_url: "https://93.184.216.34/result/video" }],
				},
			});
		if (route === "/media/video") return new Response(Bun.file(path));
		return null;
	});
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		await mkdir(directory, { mode: 0o700 });
		await writeFile(path, bytes);
		const identity = await fileIdentity(path);
		const env = { ...fixture.env, XDG_CACHE_HOME: join(scratch, "cache") };
		await writeBundledPricing(env.XDG_CACHE_HOME);
		server = await startStudio(directory, "0", false, env, fixtureBuild);
		const { origin, port } = server.origin;
		await claimOwner(page, server, crypto.randomUUID());
		await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
		const { id, checkHeldAfterRestart } = await queue(page, origin);
		const row = c2DeliveryRow();
		expect(sent).toEqual([
			JSON.stringify(buildDerivedVideoBody(row, createDerivedVideoDraft(row, prompt))),
		]);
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
		page.on("request", (request) => {
			if (request.url().startsWith(media)) local.push(request.url());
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
				offline = true;
				server = await startStudio(directory, port, false, env);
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
			const played = await playback(page, nativeRequired, positive);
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
			expect(local).toEqual(positive || played ? [media] : []);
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
			await observer.dispose();
		}
	} finally {
		await server?.stop();
		await fixture.stop();
		await rm(scratch, { recursive: true, force: true });
	}
});
