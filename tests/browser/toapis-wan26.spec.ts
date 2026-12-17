import { readFile, rm } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import check from "../../src/lib/server/providers/toapis/wan2.6.check.json";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { wan26LimitClip } from "../fixtures/video/wan26";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { loadSavedVideo } from "./saved-video-playback";
import { test } from "./studio-test";
import { expectVideoOutput } from "./video-output";

const model = "wan2.6";
const acknowledgement = check.acknowledgement.body;
const taskId = acknowledgement.id;
const prompt = "A paper boat drifts across a still pond at dawn.";
const scalars = { duration: 5, audio: true, watermark: false, prompt_extend: true };
const size = "1920*1080";
// Match the composer field order in the signed draft.
const options = {
	duration: scalars.duration,
	size,
	audio: true,
	watermark: false,
	prompt_extend: true,
};
const request = {
	operationKey: {
		provider: "toapis",
		model,
		route: "POST /v1/videos/generations",
		operation: "text-to-video",
	},
	draft: { model, operation: "text-to-video", prompt, options },
	count: 1,
	retryLimit: 0,
};

const audioField = (page: Page) =>
	page.getByRole("textbox", { name: "Reference audio URL (optional)", exact: true });

const primaryUrl = "https://93.184.216.34/result/video?key=fixture";

function wanProvider(
	download: () => Response | Promise<Response>,
	completion: object = { id: taskId, object: "generation.task", model, status: "completed" },
	alternate?: string,
) {
	const submitted: unknown[] = [];
	let url = primaryUrl;
	const fixture = startProviderFixtures(async (incoming, path) => {
		if (path === "/toapis/video-models")
			return Response.json({ success: true, object: "list", data: [{ id: model }] });
		if (path === "/toapis/video-submit") {
			submitted.push(await incoming.json());
			return Response.json(acknowledgement);
		}
		if (path === `/toapis/video-status/${taskId}`)
			return Response.json({
				...completion,
				expires_at: Math.floor(Date.now() / 1000) + 3600,
				result: {
					type: "video",
					data: [{ url, fallback_url: alternate, format: "mp4" }],
				},
			});
		if (path === "/media/video") return download();
		return null;
	}, 60);
	return {
		fixture,
		submitted,
		replace: (next: string) => {
			url = next;
		},
	};
}

async function openWan(page: Page, server: Awaited<ReturnType<typeof startStudio>>) {
	const { origin } = server.origin;
	await claimOwner(page, server, crypto.randomUUID());
	await connectProvider(page, origin, "toapis", providerFixtureKeys.restricted);
	await page.goto(`${origin}/settings/providers/toapis/models`);
	const checking = page.waitForResponse(
		(response) => new URL(response.url()).pathname === "/providers/inventory",
	);
	await page.getByRole("button", { name: "Check again: video models" }).click();
	expect((await checking).ok()).toBe(true);
	await page.goto(`${origin}/video`);
	await page.getByLabel("Video model and provider").selectOption(`toapis:${model}`);
}

function watchInputReads(page: Page) {
	const inputReads: string[] = [];
	page.on("request", (request) => {
		if (new URL(request.url()).hostname.endsWith(".example.org")) inputReads.push(request.url());
	});
	return inputReads;
}

function expectOnlyVideoRequests(
	fixture: ReturnType<typeof startProviderFixtures>,
	refreshed = false,
) {
	const key = providerFixtureKeys.restricted;
	// Apart from inventory and the result host lookup, no uploads or input reads.
	expect(
		fixture.requests.filter(
			({ path }) =>
				!["/toapis/models", "/toapis/video-models", "/dns/93.184.216.34"].includes(path),
		),
	).toEqual([
		{ path: "/toapis/video-submit", method: "POST", key },
		{ path: `/toapis/video-status/${taskId}`, method: "GET", key },
		{ path: "/media/video", method: "GET", key: null },
		...(refreshed ? [{ path: `/toapis/video-status/${taskId}`, method: "GET", key }] : []),
	]);
}

async function review(page: Page, referenceAudio?: string) {
	await page.route("**/video/review", (route) => route.continue(), { times: 1 });
	const pending = page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname === "/video/review" &&
			response.request().method() === "POST",
	);
	await page.getByRole("button", { name: "Review request" }).click();
	const response = await pending;
	expect(response.ok()).toBe(true);
	const reply = await response.json();
	const input = response.request().postDataJSON();
	expect(input.draft).not.toHaveProperty("references");
	const panel = page.getByRole("region", { name: "Review", exact: true });
	const audio = panel.getByRole("list", { name: "Reference audio", exact: true });
	if (referenceAudio) {
		expect(input.draft.referenceAudio).toBe(referenceAudio);
		const label = `Reference audio · ${new URL(referenceAudio).hostname}`;
		expect(reply.references).toEqual([label]);
		await expect(audio).toBeVisible();
		await expect(audio.getByRole("listitem")).toHaveText([label]);
		await expect(panel.locator("pre")).toBeHidden();
		await expect(panel).toContainText("WAV or MP3", { useInnerText: true });
		await expect(panel).toContainText("even when you request silence", { useInnerText: true });
	} else {
		expect(input.draft).not.toHaveProperty("referenceAudio");
		expect(reply.preview).not.toHaveProperty("metadata.audio_url");
		await expect(audio).toHaveCount(0);
		await expect(panel).not.toContainText("ToAPIs receives the full audio link");
	}
	return {
		reply,
		claim: {
			...input,
			batch: { ...input.batch, terms: reply.batch.terms, acceptUploadCost: false },
			acceptUnknown: true,
			token: reply.token,
		},
	};
}

async function changeReviewedAudio(page: Page, previous: string, next: string) {
	const field = audioField(page);
	await field.fill(previous);
	const { claim } = await review(page, previous);
	const consent = page.getByRole("checkbox", {
		name: "I accept the unknown price and Gallery Save limitations.",
		exact: true,
	});
	const queue = page.getByRole("button", { name: "Queue 1 request" });
	await expect(consent).not.toBeChecked();
	await expect(queue).toBeDisabled();
	await consent.check();
	await expect(queue).toBeEnabled();
	await field.fill(next);
	await expect(queue).toHaveCount(0);

	const { origin } = new URL(page.url());
	const stale = await ownerRequest(page).post(`${origin}/video/queue`, {
		headers: { origin },
		data: { ...claim, draft: { ...claim.draft, referenceAudio: next || undefined } },
	});
	expect(stale.status()).toBe(400);
	expect(await stale.json()).toEqual({ error: "invalid" });
}

test("ToAPIs Wan 2.6 reviews explicit dimensions and a WAV, queues once and reopens original bytes offline", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const inputReads = watchInputReads(page);
	const directory = await createOwnerDirectory();
	const cacheHome = await createOwnerDirectory();
	const bytes = wan26LimitClip();
	const { fixture, submitted } = wanProvider(() => new Response(new Uint8Array(bytes)));
	const env = { ...fixture.env, XDG_CACHE_HOME: cacheHome };
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		server = await startStudio(directory, "0", false, env);
		const { origin, port } = server.origin;
		const url = (path: string) => origin + path;
		const owner = ownerRequest(page);
		await openWan(page, server);
		await expect(audioField(page)).toHaveValue("");
		await expect(page.locator('input[type="file"]')).toHaveCount(0);
		const sizeControl = page.getByRole("combobox", { name: "Size", exact: true });
		await expect(sizeControl).toHaveValue(size);
		await expect(sizeControl.getByRole("option")).toHaveCount(10);
		await expect(page.getByLabel("Resolution", { exact: true })).toHaveCount(0);
		await expect(page.getByLabel("Aspect ratio", { exact: true })).toHaveCount(0);
		const direction = page.getByRole("textbox", { name: "Prompt", exact: true });
		const negativePrompt = page.getByRole("textbox", { name: "Negative prompt" });
		const effectTemplate = page.getByRole("textbox", { name: "Effect template" });
		await expect(negativePrompt).toHaveValue("");
		await expect(effectTemplate).toHaveValue("");
		const shot = page.getByRole("combobox", { name: "Shot type" });
		await expect(shot).toHaveValue("");
		await expect(shot.getByRole("option", { name: "Single continuous shot" })).toBeEnabled();
		await direction.fill(prompt);

		const legacy = await owner.post(url("/video/review"), {
			headers: { origin },
			data: {
				...request,
				acceptUnknown: false,
				draft: {
					...request.draft,
					options: { ...scalars, resolution: "720p", aspect_ratio: "16:9" },
				},
			},
		});
		expect(legacy.status()).toBe(400);
		expect(await legacy.json()).toEqual({ error: "invalid" });

		const panel = page.getByRole("region", { name: "Review", exact: true });
		const consent = panel.getByRole("checkbox", {
			name: "I accept the unknown price and Gallery Save limitations.",
			exact: true,
		});
		await sizeControl.selectOption("1280*720");
		const { reply: first, claim: firstClaim } = await review(page);
		expect(first.preview.size).toBe("1280*720");
		await expectVideoOutput(panel, "1280 × 720 px");
		await consent.check();
		await sizeControl.selectOption(size);
		const stale = await owner.post(url("/video/queue"), {
			headers: { origin },
			data: { ...firstClaim, draft: request.draft },
		});
		expect(stale.status()).toBe(400);
		expect(await stale.json()).toEqual({ error: "invalid" });

		const { reply, claim } = await review(page);
		await expectVideoOutput(panel, "1920 × 1080 px");
		const defaults = { ...options, model, prompt: "[Prompt hidden]", disable_nsfw: false };
		expect(reply).toMatchObject({
			blockers: [],
			requiresConsent: true,
			quote: { status: "unknown" },
		});
		expect(reply.preview).toEqual(defaults);
		for (const wording of [
			"Negative prompt omitted",
			"Shot type omitted (ToAPIs does not state a default).",
			"Prompt extend is on.",
			"Effect template omitted",
		])
			await expect(panel).toContainText(wording, { useInnerText: true });
		await expect(consent).not.toBeChecked();
		await expect(panel).toContainText(
			"ToAPIs offers no lookup for this request if its reply is lost.",
			{ useInnerText: true },
		);

		const audioUrl = "https://sound.example.org/dawn.wav?sig=private-audio%2B#sample";
		for (const held of [
			{ metadata: { audio_url: audioUrl } },
			{ "metadata.audio_url": audioUrl },
		]) {
			const draft = { ...request.draft, options: { ...options, ...held } };
			for (const [path, data] of [
				["/video/review", { ...request, draft, acceptUnknown: false }],
				["/video/queue", { ...claim, draft }],
			] as const) {
				const refused = await owner.post(url(path), { headers: { origin }, data });
				expect(refused.status()).toBe(400);
				expect(await refused.json()).toEqual({ error: "invalid" });
			}
		}
		const unauthenticated = await page.request.post(url("/video/queue"), {
			headers: { origin },
			data: claim,
		});
		expect(unauthenticated.status()).toBe(401);
		const unchecked = await owner.post(url("/video/queue"), {
			headers: { origin },
			data: { ...claim, acceptUnknown: false },
		});
		expect(unchecked.status()).toBe(400);
		expect(submitted).toEqual([]);

		const queue = page.getByRole("button", { name: "Queue 1 request" });
		await expect(queue).toBeDisabled();
		await consent.check();
		await expect(queue).toBeEnabled();
		await shot.selectOption({ label: "Cinematic cuts" });
		await expect(queue).toHaveCount(0);

		const text = `${prompt} https://notes.example.org/pond?sig=private-prompt`;
		const negative = "Avoid ripples https://notes.example.org/avoid?sig=private-negative";
		const template = "Soft dawn https://notes.example.org/look?sig=private-template";
		const privateParts =
			/notes\.example\.org|dawn\.wav|#sample|private-(prompt|negative|template|audio)/;
		await direction.fill(text);
		await negativePrompt.fill(` ${negative} `);
		await effectTemplate.fill(` ${template} `);
		await page.getByLabel("Prompt extend", { exact: true }).uncheck();
		await changeReviewedAudio(page, audioUrl.replace("%2B", "%2F"), audioUrl);
		const { reply: edited } = await review(page, audioUrl);
		const body = {
			...options,
			model,
			prompt: text,
			prompt_extend: false,
			metadata: { negative_prompt: negative, shot_type: "multi", template, audio_url: audioUrl },
			disable_nsfw: false,
		};
		expect(edited.preview).toEqual({
			...body,
			prompt: "[Prompt hidden]",
			metadata: {
				negative_prompt: "[Negative prompt hidden]",
				shot_type: "multi",
				template: "[Effect template hidden]",
				audio_url: "[Reference audio URL hidden]",
			},
		});
		expect(JSON.stringify(edited)).not.toMatch(privateParts);
		await expectVideoOutput(panel, "1920 × 1080 px");
		for (const wording of [
			`Prompt: ${prompt} [URL hidden]`,
			"Negative prompt: Avoid ripples [URL hidden]",
			"Effect template: Soft dawn [URL hidden]",
			"Shot type multi (cinematic cuts).",
			"5 seconds. Audio is on. Prompt extend is off.",
			"4,000",
		])
			await expect(panel).toContainText(wording, { useInnerText: true });
		await expect(panel).not.toContainText(privateParts);
		await panel.getByText("Outgoing request", { exact: true }).click();
		const preview = panel.locator("pre");
		await expect(preview).toBeVisible();
		expect(JSON.parse(await preview.innerText())).toEqual(edited.preview);
		await expect(consent).not.toBeChecked();
		await expect(queue).toBeDisabled();
		expect(submitted).toEqual([]);

		await consent.check();
		await page.route("**/video/queue", (route) => route.continue(), { times: 1 });
		const queuing = page.waitForResponse(
			(response) => new URL(response.url()).pathname === "/video/queue",
		);
		await queue.click();
		const queued = await queuing;
		expect(queued.ok()).toBe(true);
		const { jobId } = await queued.json();
		await viewQueuedJob(page, jobId);
		const job = page.locator(`#job-${jobId}`);
		await job.getByRole("link", { name: "Open saved video" }).click({ timeout: 25_000 });
		const gallery = url(`/gallery/${jobId}`);
		await expect(page).toHaveURL(gallery);
		expect(submitted).toEqual([body]);
		expectOnlyVideoRequests(fixture);

		await server.stop();
		await fixture.stop();
		server = await startStudio(directory, port, false, env);
		const replay = await owner.post(url("/video/queue"), {
			headers: { origin },
			data: queued.request().postDataJSON(),
		});
		expect(replay.ok()).toBe(true);
		expect(await replay.json()).toEqual({ jobId });
		await page.goto(gallery);
		await expect(await loadSavedVideo(page)).toBeVisible();
		const downloading = page.waitForEvent("download");
		await page.getByRole("link", { name: "Download video", exact: true }).click();
		const file = await downloading;
		expect(await readFile(await file.path())).toEqual(bytes);
		expect(inputReads).toEqual([]);
	} finally {
		await server?.stop();
		await fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(cacheHome, { recursive: true, force: true });
	}
});

test("ToAPIs Wan 2.6 reviews a public starting frame and an MP3, tracks one video acknowledgement and saves offline", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const inputReads = watchInputReads(page);
	const audioUrl = "http://music.example.org/pond.mp3?sig=private-audio%2B#verse";
	const first = "http://pond.example.org/boat.png?sig=private-frame%2B#crop";
	const frame = first.replace("pond.example.org", "dawn.example.org");
	const direction = "Follow the boat https://notes.example.org/route?sig=private-direction";
	const negative = "Avoid glare https://notes.example.org/avoid?sig=private-negative";
	const template = "Morning mist https://notes.example.org/look?sig=private-template";
	const privateParts =
		/boat\.png|pond\.mp3|#verse|private-(frame|direction|negative|template|audio)|#crop|notes\.example\.org/;
	const directory = await createOwnerDirectory();
	const cacheHome = await createOwnerDirectory();
	const bytes = wan26LimitClip();
	const { fixture, submitted } = wanProvider(
		() => new Response(new Uint8Array(bytes)),
		check.reads.at(-1)?.body,
	);
	const env = { ...fixture.env, XDG_CACHE_HOME: cacheHome };
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		server = await startStudio(directory, "0", false, env);
		const { origin, port } = server.origin;
		await openWan(page, server);
		await page.getByRole("radio", { name: "Animate a still", exact: true }).check();
		await expect(page.locator('input[type="file"]')).toHaveCount(0);
		await expect(page.getByRole("textbox", { name: "Ending frame" })).toHaveCount(0);
		await expect(page.getByLabel("Size", { exact: true })).toHaveCount(0);
		await expect(page.getByRole("radio", { name: /model default/i })).toBeChecked();
		const start = page.getByRole("textbox", { name: "Starting frame" });
		const panel = page.getByRole("region", { name: "Review", exact: true });
		const frames = panel.getByRole("list", { name: "Frames" }).getByRole("listitem");
		const consent = panel.getByRole("checkbox", {
			name: "I accept the unknown price and Gallery Save limitations.",
			exact: true,
		});
		const queue = panel.getByRole("button", { name: "Queue 1 request" });
		await start.fill(first);
		await expect(audioField(page)).toHaveValue("");
		const { reply: initial } = await review(page);
		expect(initial.preview).toEqual({
			...scalars,
			model,
			resolution: "1080p",
			image_urls: ["Starting frame · pond.example.org"],
			disable_nsfw: false,
		});
		expect(JSON.stringify(initial)).not.toMatch(privateParts);
		await expectVideoOutput(panel, "1080p");
		await expect(frames).toHaveText(["Starting frame · pond.example.org"]);
		await expect(panel).toContainText(/ratio.*(?:unset|omitted|left out)/i, { useInnerText: true });
		await expect(panel).toContainText(/default.*16:9|16:9.*default/i, { useInnerText: true });
		await expect(panel).not.toContainText(privateParts);
		await expect(consent).not.toBeChecked();
		await consent.check();
		await expect(queue).toBeEnabled();

		await start.fill(frame);
		await expect(queue).toHaveCount(0);
		await page.getByLabel("Duration (seconds)", { exact: true }).selectOption("2");
		await page.getByLabel("Resolution", { exact: true }).selectOption("720p");
		await page.getByRole("radio", { name: "9:16", exact: true }).check();
		await page.getByLabel("Audio", { exact: true }).uncheck();
		await page.getByLabel("Prompt extend", { exact: true }).uncheck();
		await page.getByLabel("Watermark", { exact: true }).check();
		await page.getByRole("textbox", { name: "Seed (optional)" }).fill("-7");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(` ${direction} `);
		await page.getByRole("textbox", { name: "Negative prompt" }).fill(` ${negative} `);
		await review(page);
		await expect(consent).not.toBeChecked();
		await expect(queue).toBeDisabled();
		await consent.check();
		await expect(queue).toBeEnabled();
		await page.getByRole("textbox", { name: "Effect template" }).fill(` ${template} `);
		await expect(queue).toHaveCount(0);

		await changeReviewedAudio(page, audioUrl, "");
		await review(page);
		await expect(consent).not.toBeChecked();
		await expect(queue).toBeDisabled();
		await consent.check();
		await expect(queue).toBeEnabled();
		await audioField(page).fill(audioUrl);
		await expect(queue).toHaveCount(0);
		const { reply } = await review(page, audioUrl);
		expect(reply).toMatchObject({
			blockers: [],
			requiresConsent: true,
			quote: { status: "unknown" },
		});
		const body = {
			model,
			image_urls: [frame],
			prompt: direction,
			metadata: { negative_prompt: negative, template, audio_url: audioUrl },
			duration: 2,
			resolution: "720p",
			aspect_ratio: "9:16",
			audio: false,
			prompt_extend: false,
			watermark: true,
			seed: -7,
			disable_nsfw: false,
		};
		expect(reply.preview).toEqual({
			...body,
			image_urls: ["Starting frame · dawn.example.org"],
			prompt: "[Prompt hidden]",
			metadata: {
				negative_prompt: "[Negative prompt hidden]",
				template: "[Effect template hidden]",
				audio_url: "[Reference audio URL hidden]",
			},
		});
		expect(JSON.stringify(reply)).not.toMatch(privateParts);
		await expectVideoOutput(panel, "720p · 9:16");
		await expect(frames).toHaveText(["Starting frame · dawn.example.org"]);
		for (const wording of [
			"Clip count unknown, zero submission retries, zero new uploads",
			"Siluet assumes one clip. ToAPIs does not state how many clips this model returns.",
			"10 MB",
			"360",
			"2,000",
			"1:3",
			"3:1",
			/resolution.*(?:precedence|priority|overrides|comes first)/i,
			"Audio is off. Prompt extend is off.",
			"Follow the boat",
			"Avoid glare",
			"Morning mist",
			/seed\D{0,15}-7/i,
			/infer.*\bvideo\b|\bvideo\b.*infer/i,
		])
			await expect(panel).toContainText(wording, { useInnerText: true });
		await expect(panel).not.toContainText(privateParts);
		await panel.getByText("Outgoing request", { exact: true }).click();
		const preview = panel.locator("pre");
		await expect(preview).toBeVisible();
		expect(JSON.parse(await preview.innerText())).toEqual(reply.preview);
		await expect(consent).not.toBeChecked();
		await expect(queue).toBeDisabled();
		expect(submitted).toEqual([]);

		await consent.check();
		const queuing = page.waitForResponse(
			(response) => new URL(response.url()).pathname === "/video/queue",
		);
		await queue.click();
		const queued = await queuing;
		expect(queued.ok()).toBe(true);
		const { jobId } = await queued.json();
		await viewQueuedJob(page, jobId);
		await page
			.locator(`#job-${jobId}`)
			.getByRole("link", { name: "Open saved video" })
			.click({ timeout: 25_000 });
		const gallery = `${origin}/gallery/${jobId}`;
		await expect(page).toHaveURL(gallery);
		await server.stop();
		await fixture.stop();

		server = await startStudio(directory, port, false, env);
		await page.goto(gallery);
		await expect(await loadSavedVideo(page)).toBeVisible();
		const downloading = page.waitForEvent("download");
		await page.getByRole("link", { name: "Download video", exact: true }).click();
		const file = await downloading;
		expect(await readFile(await file.path())).toEqual(bytes);
		expect(inputReads).toEqual([]);
		expect(submitted).toEqual([body]);
		expectOnlyVideoRequests(fixture);
	} finally {
		await server?.stop();
		await fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(cacheHome, { recursive: true, force: true });
	}
});

// Even a transient disclosure while the watch is closing is a failure.
function observeDisclosure(page: Page) {
	return page.evaluateHandle((url) => {
		const seen = { stale: false };
		new MutationObserver(() => {
			if (document.body.textContent?.includes(url)) seen.stale = true;
		}).observe(document.body, { childList: true, subtree: true, characterData: true });
		return seen;
	}, primaryUrl);
}

async function delayShow(page: Page, release: Promise<void>) {
	const held = Promise.withResolvers<{ status: number; url: string }>();
	await page.route(
		"**/jobs/result-link",
		async (route) => {
			try {
				const response = await route.fetch();
				held.resolve({ status: response.status(), url: (await response.json()).url });
				await release;
				await route.fulfill({ response });
			} catch (error) {
				held.reject(error);
				throw error;
			}
		},
		{ times: 1 },
	);
	return { ready: held.promise };
}

// Hold the real watch headers without draining the stream, or the successful
// verification response which follows those headers. Both must match Show.
async function delayCheck(page: Page, verification: boolean) {
	const held = await page.evaluateHandle((verify) => {
		const actual = window.fetch;
		const ready = Promise.withResolvers<{ status: number; revision: string | null }>();
		const release = Promise.withResolvers<void>();
		let reads = 0;
		window.fetch = Object.assign(
			async (input: RequestInfo | URL, init?: RequestInit) => {
				const hold = verify
					? input === "/jobs/result-link" && ++reads === 2
					: input === "/jobs/result-link/watch";
				if (!hold) return actual(input, init);
				window.fetch = actual;
				const response = await actual(input, init);
				const revision = verify
					? (await response.clone().json()).revision
					: response.headers.get("X-Revision");
				ready.resolve({ status: response.status, revision });
				await release.promise;
				return response;
			},
			{ preconnect: actual.preconnect },
		);
		return { ready: ready.promise, release: release.resolve };
	}, verification);
	const shown = page.waitForResponse("**/jobs/result-link");
	return {
		async check() {
			const response = await shown;
			expect(response.status()).toBe(200);
			const { url, revision } = await response.json();
			expect(url).toBe(primaryUrl);
			expect(revision).toEqual(expect.any(String));
			expect(await held.evaluate(({ ready }) => ready)).toEqual({ status: 200, revision });
		},
		release: () => held.evaluate(({ release }) => release()),
	};
}

for (const [refresh, disclosure] of [
	[false, "open"],
	[false, "pending"],
	[false, "delayed watch"],
	[true, "open"],
	[true, "pending"],
	[true, "delayed verification"],
] as const) {
	const title = refresh
		? `Wan Refresh replaces ${disclosure} provider link`
		: `Wan Save revokes ${disclosure} provider link on redirect to reference audio`;
	test(title, async ({ page }) => {
		test.setTimeout(60_000);
		const audioUrl = "http://music.example.org/reeds.mp3?sig=private-audio#verse";
		const alternateUrl = "https://93.184.216.34/result/video?key=alternate";
		const inputReads = watchInputReads(page);
		const directory = await createOwnerDirectory();
		const cacheHome = await createOwnerDirectory();
		const redirect = Promise.withResolvers<void>();
		const releaseShow = Promise.withResolvers<void>();
		const releaseHistory = Promise.withResolvers<void>();
		const { fixture, submitted, replace } = wanProvider(
			async () => {
				if (refresh) return new Response(new Uint8Array(wan26LimitClip()));
				await redirect.promise;
				return Response.redirect(audioUrl.replace("http:", "https:").split("#")[0], 302);
			},
			undefined,
			alternateUrl,
		);
		let server: Awaited<ReturnType<typeof startStudio>> | undefined;
		try {
			server = await startStudio(directory, "0", false, {
				...fixture.env,
				XDG_CACHE_HOME: cacheHome,
			});
			await openWan(page, server);
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
			await audioField(page).fill(audioUrl);
			await review(page, audioUrl);
			await page
				.getByRole("checkbox", { name: "I accept the unknown price and Gallery Save limitations." })
				.check();
			const queued = page.waitForResponse("**/video/queue");
			await page.getByRole("button", { name: "Queue 1 request" }).click();
			const { jobId } = await (await queued).json();
			await viewQueuedJob(page, jobId);
			const list = page.getByRole("list", { name: "Provider links" });
			const primary = list.getByRole("listitem").filter({ hasNotText: "Alternate" });
			const alternate = list.getByRole("listitem").filter({ hasText: "Alternate" });
			const show = primary.getByRole("button", { name: "Show provider link" });
			const copy = primary.getByRole("button", { name: "Copy link" });
			await expect(show).toBeVisible({ timeout: 25_000 });
			await expect.poll(() => fixture.requests.some((r) => r.path === "/media/video")).toBe(true);
			const refreshStatus = page.getByRole("button", { name: "Refresh status", exact: true });
			if (refresh) {
				await expect(page.getByRole("link", { name: "Open saved video" })).toBeVisible();
				await expect(refreshStatus).toBeEnabled({ timeout: 20_000 });
			}
			// A stalled Jobs refresh must never keep the old disclosure alive.
			await page.route(`**/jobs/${jobId}/__data.json*`, async (route) => {
				await releaseHistory.promise;
				await route.continue();
			});
			const rendered = disclosure === "open" ? undefined : await observeDisclosure(page);
			const pending =
				disclosure === "pending" ? await delayShow(page, releaseShow.promise) : undefined;
			const delayed =
				disclosure === "delayed watch" || disclosure === "delayed verification"
					? await delayCheck(page, disclosure === "delayed verification")
					: undefined;
			await show.click();
			if (pending || delayed) {
				if (pending) expect(await pending.ready).toEqual({ status: 200, url: primaryUrl });
				await delayed?.check();
				await expect(primary).toContainText("Loading provider link");
			} else {
				await expect(primary.getByText(primaryUrl, { exact: true })).toBeVisible();
				await expect(copy).toBeVisible();
			}
			const hide = primary.getByRole("button", { name: "Hide provider link" });
			await expect(hide).toBeVisible();
			const { origin } = server.origin;
			const current = () =>
				ownerRequest(page).post(`${origin}/jobs/result-link`, {
					headers: { origin },
					data: { id: jobId, position: 1, role: "primary" },
				});
			const replacement = "https://93.184.216.34/result/video?key=replacement";
			if (refresh) {
				replace(replacement);
				const updated = page.waitForResponse(
					(response) =>
						response.request().method() === "POST" &&
						new URL(response.url()).search.includes("refresh"),
				);
				await refreshStatus.click();
				expect((await updated).ok()).toBe(true);
				expect(await (await current()).json()).toMatchObject({ url: replacement });
			} else {
				redirect.resolve();
				await expect.poll(async () => (await current()).status()).toBe(404);
			}
			if (pending) {
				const late = page.waitForResponse("**/jobs/result-link");
				releaseShow.resolve();
				const response = await late;
				expect(response.status()).toBe(200);
				await response.finished();
			}
			await delayed?.release();
			await expect(hide).toHaveCount(0, { timeout: 10_000 });
			await expect(copy).toHaveCount(0);
			await expect(list).not.toContainText(primaryUrl);
			if (rendered) expect(await rendered.jsonValue()).toEqual({ stale: false });
			releaseHistory.resolve();
			if (refresh) {
				await expect(refreshStatus).toBeVisible();
				await show.click();
				await expect(primary.getByText(replacement, { exact: true })).toBeVisible();
				await primary.getByRole("button", { name: "Hide provider link" }).click();
			} else {
				await expect(primary).toContainText("Provider link unavailable", { timeout: 10_000 });
				await expect(primary.getByRole("button")).toHaveCount(0);
			}
			await alternate.getByRole("button", { name: "Show provider link" }).click();
			await expect(alternate.getByText(alternateUrl, { exact: true })).toBeVisible();
			await expect(alternate.getByRole("button", { name: "Copy link" })).toBeVisible();
			await alternate.getByRole("button", { name: "Hide provider link" }).click();
			expect(submitted).toEqual([expect.objectContaining({ metadata: { audio_url: audioUrl } })]);
			expectOnlyVideoRequests(fixture, refresh);
			expect(inputReads).toEqual([]);
		} finally {
			redirect.resolve();
			releaseShow.resolve();
			releaseHistory.resolve();
			await server?.stop();
			await fixture.stop();
			await rm(directory, { recursive: true, force: true });
			await rm(cacheHome, { recursive: true, force: true });
		}
	});
}
