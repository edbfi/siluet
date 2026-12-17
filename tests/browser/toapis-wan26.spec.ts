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

async function review(page: Page) {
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
	return {
		...reply,
		batch: {
			...response.request().postDataJSON().batch,
			terms: reply.batch.terms,
			acceptUploadCost: false,
		},
	};
}

test("ToAPIs Wan 2.6 reviews explicit dimensions, queues once and reopens original bytes offline", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	const cacheHome = await createOwnerDirectory();
	const bytes = wan26LimitClip();
	const submitted: unknown[] = [];
	const fixture = startProviderFixtures(async (incoming, path) => {
		if (path === "/toapis/video-models")
			return Response.json({ success: true, object: "list", data: [{ id: model }] });
		if (path === "/toapis/video-submit") {
			submitted.push(await incoming.json());
			return Response.json(acknowledgement);
		}
		if (path === `/toapis/video-status/${taskId}`)
			return Response.json({
				id: taskId,
				object: "generation.task",
				model,
				status: "completed",
				expires_at: Math.floor(Date.now() / 1000) + 3600,
				result: {
					type: "video",
					data: [{ url: "https://93.184.216.34/result/video?key=fixture", format: "mp4" }],
				},
			});
		if (path === "/media/video") return new Response(new Uint8Array(bytes));
		return null;
	});
	const env = { ...fixture.env, XDG_CACHE_HOME: cacheHome };
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		server = await startStudio(directory, "0", false, env);
		const { origin, port } = server.origin;
		const url = (path: string) => origin + path;
		const owner = ownerRequest(page);
		await claimOwner(page, server, crypto.randomUUID());
		await connectProvider(page, origin, "toapis", providerFixtureKeys.restricted);
		await page.goto(url("/settings/providers/toapis/models"));
		const checking = page.waitForResponse(
			(response) => new URL(response.url()).pathname === "/providers/inventory",
		);
		await page.getByRole("button", { name: "Check again: video models" }).click();
		expect((await checking).ok()).toBe(true);

		await page.goto(url("/video"));
		await page.getByLabel("Video model and provider").selectOption(`toapis:${model}`);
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
		const first = await review(page);
		expect(first.preview.size).toBe("1280*720");
		await expectVideoOutput(panel, "1280 × 720 px");
		await consent.check();
		await sizeControl.selectOption(size);
		const stale = await owner.post(url("/video/queue"), {
			headers: { origin },
			data: { ...request, batch: first.batch, acceptUnknown: true, token: first.token },
		});
		expect(stale.status()).toBe(400);
		expect(await stale.json()).toEqual({ error: "invalid" });

		const reply = await review(page);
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
		for (const wording of [
			"ToAPIs specifies 1920 × 1080 output pixels",
			"ToAPIs does not document disable_nsfw for this model.",
			"ToAPIs offers no lookup for this request if its reply is lost.",
			"ToAPIs does not state how many clips this model returns.",
			"ToAPIs does not state this model's file format.",
			"Gallery saves complete H.264/AAC MP4 files up to 15 seconds",
		])
			await expect(panel.getByText(wording, { exact: false })).toBeVisible();

		const claim = { ...request, batch: reply.batch, acceptUnknown: true, token: reply.token };
		const audioUrl = "https://cdn.example.net/audio.wav";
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
		const privateParts = /notes\.example\.org|private-(prompt|negative|template)/;
		await direction.fill(text);
		await negativePrompt.fill(` ${negative} `);
		await effectTemplate.fill(` ${template} `);
		await page.getByLabel("Prompt extend", { exact: true }).uncheck();
		const edited = await review(page);
		const body = {
			...options,
			model,
			prompt: text,
			prompt_extend: false,
			metadata: { negative_prompt: negative, shot_type: "multi", template },
			disable_nsfw: false,
		};
		expect(edited.preview).toEqual({
			...body,
			prompt: "[Prompt hidden]",
			metadata: {
				negative_prompt: "[Negative prompt hidden]",
				shot_type: "multi",
				template: "[Effect template hidden]",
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
		expect(fixture.requests.filter(({ path }) => path.startsWith("/toapis/video-status"))).toEqual([
			{
				path: `/toapis/video-status/${taskId}`,
				method: "GET",
				key: providerFixtureKeys.restricted,
			},
		]);
		expect(fixture.requests.filter(({ path }) => path === "/toapis/video-submit")).toEqual([
			{ path: "/toapis/video-submit", method: "POST", key: providerFixtureKeys.restricted },
		]);
		expect(fixture.requests.filter(({ path }) => path === "/media/video")).toEqual([
			{ path: "/media/video", method: "GET", key: null },
		]);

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
	} finally {
		await server?.stop();
		await fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(cacheHome, { recursive: true, force: true });
	}
});

test("ToAPIs Wan 2.6 reviews a public starting frame, tracks one video acknowledgement and saves offline", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const first = "http://pond.example.org/boat.png?sig=private-frame%2B#crop";
	const frame = first.replace("pond.example.org", "dawn.example.org");
	const direction = "Follow the boat https://notes.example.org/route?sig=private-direction";
	const negative = "Avoid glare https://notes.example.org/avoid?sig=private-negative";
	const template = "Morning mist https://notes.example.org/look?sig=private-template";
	const privateParts =
		/boat\.png|private-(frame|direction|negative|template)|#crop|notes\.example\.org/;
	const inputReads: string[] = [];
	page.on("request", (request) => {
		if (new URL(request.url()).hostname.endsWith(".example.org")) inputReads.push(request.url());
	});

	const directory = await createOwnerDirectory();
	const cacheHome = await createOwnerDirectory();
	const bytes = wan26LimitClip();
	const submitted: unknown[] = [];
	const fixture = startProviderFixtures(async (incoming, path) => {
		if (path === "/toapis/video-models")
			return Response.json({ success: true, object: "list", data: [{ id: model }] });
		if (path === "/toapis/video-submit") {
			submitted.push(await incoming.json());
			return Response.json(acknowledgement);
		}
		if (path === `/toapis/video-status/${taskId}`)
			return Response.json({
				...check.reads.at(-1)?.body,
				expires_at: Math.floor(Date.now() / 1000) + 3600,
				result: {
					type: "video",
					data: [{ url: "https://93.184.216.34/result/video?key=fixture", format: "mp4" }],
				},
			});
		if (path === "/media/video") return new Response(new Uint8Array(bytes));
		return null;
	});
	const env = { ...fixture.env, XDG_CACHE_HOME: cacheHome };
	const key = providerFixtureKeys.restricted;
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		server = await startStudio(directory, "0", false, env);
		const { origin, port } = server.origin;
		await claimOwner(page, server, crypto.randomUUID());
		await connectProvider(page, origin, "toapis", key);
		await page.goto(`${origin}/settings/providers/toapis/models`);
		const checking = page.waitForResponse(
			(response) => new URL(response.url()).pathname === "/providers/inventory",
		);
		await page.getByRole("button", { name: "Check again: video models" }).click();
		expect((await checking).ok()).toBe(true);

		await page.goto(`${origin}/video`);
		await page.getByLabel("Video model and provider").selectOption(`toapis:${model}`);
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
		const initial = await review(page);
		expect(initial.preview).toEqual({
			...scalars,
			model,
			resolution: "1080p",
			image_urls: [expect.stringContaining("Starting frame")],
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

		const reply = await review(page);
		expect(reply).toMatchObject({
			blockers: [],
			requiresConsent: true,
			quote: { status: "unknown" },
		});
		const body = {
			model,
			image_urls: [frame],
			prompt: direction,
			metadata: { negative_prompt: negative, template },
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
			image_urls: [expect.stringContaining("Starting frame")],
			prompt: "[Prompt hidden]",
			metadata: {
				negative_prompt: "[Negative prompt hidden]",
				template: expect.stringMatching(/^\[(?:Effect )?template hidden\]$/i),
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
			"Follow the boat",
			"Avoid glare",
			"Morning mist",
			"4,000",
			/seed\D{0,15}-7/i,
			"Total unknown.",
			/per second/i,
			"disable_nsfw",
			check.date,
			check.page.sha256,
			/offline/i,
			/(?:^|\s)toapis\.com\b/i,
			"api.toapis.com",
			/1080p/,
			/infer.*\bvideo\b|\bvideo\b.*infer/i,
			/no lookup/i,
			/lost/i,
			/conflict/i,
			/may still charge|may still be charged/i,
			/15 seconds.*1 second/i,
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
		]);
	} finally {
		await server?.stop();
		await fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(cacheHome, { recursive: true, force: true });
	}
});
