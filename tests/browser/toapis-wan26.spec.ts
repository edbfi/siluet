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
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);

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
		const body = { ...options, model, prompt, disable_nsfw: false };
		expect(reply).toMatchObject({
			preview: body,
			blockers: [],
			requiresConsent: true,
			quote: { status: "unknown" },
		});
		expect(reply.preview).toEqual(body);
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
		const replay = await owner.post(url("/video/queue"), { headers: { origin }, data: claim });
		expect(replay.ok()).toBe(true);
		expect(await replay.json()).toEqual({ jobId });
		await page.goto(gallery);
		await expect(await loadSavedVideo(page)).toBeVisible();
		const downloading = page.waitForEvent("download");
		await page.getByRole("link", { name: "Download video", exact: true }).click();
		const file = await downloading;
		expect(await readFile(await file.path())).toEqual(bytes);
		expect(submitted).toEqual([body]);
	} finally {
		await server?.stop();
		await fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(cacheHome, { recursive: true, force: true });
	}
});
