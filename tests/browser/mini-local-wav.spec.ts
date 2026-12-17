import { readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { openDiagnosticStore } from "../../src/lib/server/db/diagnostic-store";
import { pcmFormat, pcmSamples, wave } from "../fixtures/audio/wav";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { seedanceProvider } from "../fixtures/seedance-provider";
import { h264Aac } from "../fixtures/video/mp4-boxes";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { loadSavedVideo } from "./saved-video-playback";
import { test } from "./studio-test";

const model = "seedance-2-mini";
const prompt = "Use image 1 and follow audio 1.";
const image = "https://mini-image.example.com/private.png?sig=private-image";
const uploaded = "https://mini-audio.example.net/private.wav?sig=private-upload";
const fmt = pcmFormat();
const samples = pcmSamples(16_000);
const prepared = wave([
	["fmt ", fmt],
	["data", samples],
]);
const marked = (chunk: Uint8Array) =>
	wave([
		["fmt ", fmt],
		["JUNK", chunk],
		["data", samples],
	]);
const wav = marked(Buffer.from("private-WAV-marker"));
const payload = (buffer: Buffer) => ({ name: "private-name.wav", mimeType: "audio/wav", buffer });

async function composer(page: Page, origin: string) {
	await page.goto(`${origin}/video?model=toapis:${model}`);
	await page.getByRole("radio", { name: "Guide with images and audio" }).check();
	await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
	await page.getByRole("textbox", { name: "Reference image", exact: true }).fill(image);
}

for (const journey of ["ready", "pending", "original", "refused"] as const) {
	test(`Mini local WAV ${journey}: ${journey === "refused" ? "idle Jobs opens an upload report" : "Review, Queue, verified Save and offline reopen"}`, async ({
		page,
	}) => {
		test.setTimeout(120_000);
		const directory = await createOwnerDirectory();
		const video = h264Aac();
		const sends: string[] = [];
		const images =
			journey === "pending" || journey === "original" ? [image, `${image}-side`] : [image];
		const wavPosition = images.length + 1;
		const provider = seedanceProvider(
			video,
			async (request) => {
				sends.push("generation");
				const body = await request.json();
				expect(body).toEqual({
					model,
					prompt,
					duration: 10,
					resolution: journey === "pending" ? "480p" : "720p",
					aspect_ratio: journey === "pending" ? "21:9" : "16:9",
					...(journey === "pending" && { seed: 0, watermark: false }),
					generate_audio: true,
					disable_nsfw: false,
					return_last_frame: false,
					image_with_roles: images.map((url) => ({ url, role: "reference_image" })),
					audio_with_roles: [{ url: uploaded, role: "reference_audio" }],
					client_business_id: expect.stringMatching(/^siluet-[a-f0-9-]{36}$/),
				});
				return body.client_business_id;
			},
			model,
		);
		const fixture = startProviderFixtures(async (request, path) => {
			if (path !== "/toapis/audio-upload") return provider(request, path);
			sends.push("upload");
			// Bun's FormData parser normalizes WAV aliases. Compare the raw wire, including MIME.
			const boundary = request.headers
				.get("content-type")
				?.match(/^multipart\/form-data; boundary=(siluet-[a-f0-9-]+)$/)?.[1];
			if (!boundary) throw new Error("Missing multipart boundary.");
			const sent = journey === "original" ? wav : prepared;
			const frame = Buffer.concat([
				Buffer.from(
					`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="reference.wav"\r\nContent-Type: audio/wav\r\n\r\n`,
				),
				sent,
				Buffer.from(`\r\n--${boundary}--\r\n`),
			]);
			expect(request.headers.get("content-length")).toBe(String(frame.length));
			expect(Buffer.from(await request.arrayBuffer())).toEqual(frame);
			// A temporary upload error retries this transfer. The generation still has one POST.
			if (journey === "pending" && sends.length === 1) return Response.json({}, { status: 503 });
			if (journey === "refused")
				return Response.json(
					{ error: { code: "access_denied", message: `Refused ${image} ${uploaded}` } },
					{ status: 403 },
				);
			return Response.json({
				success: true,
				data: { id: "fixture-wav", url: uploaded, mime_type: "audio/wav", size: sent.length },
			});
		});
		let server: Awaited<ReturnType<typeof startStudio>> | undefined;
		const release = Promise.withResolvers<void>();
		try {
			server = await startStudio(directory, "0", false, fixture.env);
			const { origin, port } = server.origin;
			await page.route(
				(url) => url.origin !== origin,
				(route) => route.abort(),
			);
			await claimOwner(page, server, crypto.randomUUID());
			await connectProvider(page, origin, "toapis", providerFixtureKeys.restricted);
			await page.goto(`${origin}/settings/providers/toapis/models`);
			const inventory = page.waitForResponse((response) =>
				response.url().endsWith("/providers/inventory"),
			);
			await page.getByRole("button", { name: "Check again: video models" }).click();
			expect((await inventory).ok()).toBe(true);
			if (journey === "original") {
				await page.goto(`${origin}/settings/privacy`);
				await page.getByRole("switch", { name: "Remove metadata before upload" }).uncheck();
				await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
			}
			await composer(page, origin);
			const preflight = fixture.requests.length;
			const panel = page.getByRole("region", { name: "Review", exact: true });
			const queuePath = "/video/file-queue";
			const reviewPath = "/video/file-review";
			let reviewRequests = 0;
			let queueRequests = 0;
			page.on("request", (request) => {
				const { pathname } = new URL(request.url());
				if (pathname === queuePath) queueRequests++;
				if (pathname === reviewPath) reviewRequests++;
			});
			const audio = page.getByLabel("Attach WAV", { exact: true });
			const scratch = join(directory, "scratch", "av");
			const requestReview = page.getByRole("button", { name: "Review request", exact: true });
			const atReview = () =>
				page.waitForResponse((response) => new URL(response.url()).pathname === reviewPath);
			const staging = (path: string, buffer: Buffer, extra = {}) =>
				ownerRequest(page).post(`${origin}${path}`, {
					headers: { origin, "content-type": "application/octet-stream", ...extra },
					data: buffer,
				});

			if (journey === "ready") {
				const draft = crypto.randomUUID();
				const base = `/image/files/${draft}`;
				const audioPath = `/video/files/${draft}/audio`;
				expect((await staging(audioPath, wav, { "sec-fetch-site": "cross-site" })).status()).toBe(
					403,
				);
				expect((await staging(audioPath, wav)).status()).toBe(400);
				const numbered = { "x-siluet-stage-generation": "1" };
				const pngHeader = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
				expect(await (await staging(audioPath, pngHeader, numbered)).json()).toMatchObject({
					code: "format",
				});
				expect(await (await staging(base, wav)).json()).toMatchObject({ code: "format" });
				expect(await readdir(scratch)).toEqual([]);
				const cap = marked(Buffer.alloc(32_000_000 - prepared.length - 8));
				expect(cap.length).toBe(32_000_000);
				const atCap = await staging(audioPath, cap, numbered);
				expect(atCap.status()).toBe(200);
				expect(await atCap.json()).toMatchObject({
					stage: { size: prepared.length, mime: "audio/wav" },
				});
				expect(
					(
						await ownerRequest(page).delete(`${origin}${audioPath}`, { headers: { origin } })
					).status(),
				).toBe(204);
				expect(await readdir(scratch)).toEqual([]);
			}
			if (journey === "original") {
				// Playwright carries a large File by path. The built adapter gets its real declared length.
				const path = join(directory, "private-oversize.wav");
				await writeFile(path, marked(Buffer.alloc(15_000_000)));
				await audio.setInputFiles(path);
				await expect(page.getByText("File checked · Not cleaned.")).toBeVisible();
				const refusal = atReview();
				await requestReview.click();
				expect((await refusal).status()).toBe(413);
				await expect(page.getByText(/The WAV to upload exceeds 15 MB/)).toBeVisible();
				expect(fixture.requests).toHaveLength(preflight);
				await page.getByRole("button", { name: "Remove the file for audio reference" }).click();
				await expect.poll(() => readdir(scratch)).toEqual([]);
			}
			if (images.length > 1)
				await page.route("**/video/files/*/audio", async (route) => {
					if (route.request().method() === "POST") await release.promise;
					await route.continue();
				});
			await audio.setInputFiles(payload(wav));
			let provisionalToken: string | undefined;
			let reviewing = atReview();
			if (images.length > 1) {
				if (journey === "original") {
					await requestReview.click();
					expect((await (await reviewing).json()).provisional).toBe(true);
					await panel.getByRole("button", { name: "Review when ready" }).click();
					await expect(
						page.getByText("Preparing files · will open Review when ready"),
					).toBeVisible();
				}
				await page.getByRole("button", { name: "Add a reference image" }).click();
				await page.getByRole("textbox", { name: "Reference image 2" }).fill(images[1]);
				if (journey === "original") {
					await expect(panel.getByText("Review cancelled.")).toBeVisible();
					const before = reviewRequests;
					release.resolve();
					await expect(page.getByText("File checked · Not cleaned.")).toBeVisible();
					await expect(requestReview).toBeEnabled();
					expect(reviewRequests).toBe(before);
					expect(queueRequests).toBe(0);
					reviewing = atReview();
				}
			}
			const queue = panel.getByRole("button", { name: "Queue 1 request" });
			const transfer = panel.getByRole("checkbox", {
				name: /agree to send (the|all) complete reference image link/,
			});
			const total = panel.getByRole("checkbox", { name: "I accept the unknown total charge." });
			const upload = panel.getByRole("checkbox", {
				name: "I accept the unknown cost of the new uploads.",
			});
			if (journey === "pending") {
				await page.getByRole("combobox", { name: "Resolution" }).selectOption("480p");
				await page.getByRole("radio", { name: "21:9", exact: true }).check();
				const seed = page.getByRole("textbox", { name: "Seed (optional)", exact: true });
				const watermark = page.getByRole("combobox", { name: "Watermark", exact: true });
				await seed.fill("0");
				await watermark.selectOption({ label: "Off" });
				await requestReview.click();
				const provisional = await (await reviewing).json();
				expect(provisional).toMatchObject({
					provisional: true,
					preview: { seed: 0, watermark: false },
					unresolved: ["audio properties"],
					files: [],
					token: expect.any(String),
				});
				provisionalToken = provisional.token;
				await expect(panel.getByText(/Waiting for audio properties/)).toBeVisible();
				await expect(panel.getByRole("button", { name: /Queue/ })).toHaveCount(0);
				await expect(panel.getByRole("checkbox")).toHaveCount(0);
				reviewing = atReview();
				await panel.getByRole("button", { name: "Review when ready" }).click();
				await expect(page.getByText("Preparing files · will open Review when ready")).toBeVisible();
				expect(fixture.requests).toHaveLength(preflight);
				release.resolve();
				// Even restoring the setting must leave the previous approvals behind.
				for (const field of ["seed", "watermark"]) {
					const current = await reviewing;
					expect(current.ok()).toBe(true);
					expect((await current.json()).preview).toMatchObject({ seed: 0, watermark: false });
					await transfer.check();
					await total.check();
					await upload.check();
					await expect(queue).toBeEnabled();
					if (field === "seed") await seed.fill("-1");
					else await watermark.selectOption({ label: "On" });
					await expect(queue).toHaveCount(0);
					if (field === "seed") await seed.fill("0");
					else await watermark.selectOption({ label: "Off" });
					reviewing = atReview();
					await requestReview.click();
					await expect(queue).toBeDisabled();
					for (const approval of [transfer, total, upload])
						await expect(approval).not.toBeChecked();
				}
			} else {
				await expect(
					page.getByText(
						journey === "original" ? "File checked · Not cleaned." : "Cleaned copy ready.",
					),
				).toBeVisible();
				await requestReview.click();
			}
			const response = await reviewing;
			expect(response.ok()).toBe(true);
			const { files, token, preview, batch } = await response.json();
			expect(token).not.toBe(provisionalToken);
			expect(batch).toMatchObject({
				position: 1,
				status: ["upload"],
				terms: {
					requiresUploadConsent: true,
					slots: [{ position: wavPosition, copy: 1, transfer: "first" }],
				},
			});
			const [{ position, stage }] = files;
			expect(position).toBe(wavPosition);
			expect(stage.mime).toBe("audio/wav");
			expect(stage.size).toBe(journey === "original" ? wav.length : prepared.length);
			expect(preview.image_with_roles).toEqual(
				images.map((_, i) => ({
					role: "reference_image",
					url:
						images.length === 1
							? "[Reference image URL hidden]"
							: `[Reference image ${i + 1} URL hidden]`,
				})),
			);
			expect(preview.audio_with_roles[0].url).toBe("[Audio reference WAV upload]");
			expect(await readdir(scratch)).toEqual([stage.handle]);
			expect((await stat(join(scratch, stage.handle))).mode & 0o777).toBe(0o600);
			expect(
				(
					await ownerRequest(page).get(`${origin}/image/files/${stage.draft}/${stage.handle}`)
				).status(),
			).toBe(404);

			await expect(panel.getByText(`Slot ${wavPosition} · Copy 1 · First upload`)).toBeVisible();
			await expect(panel.getByText(/2\.000 seconds.*8,000 Hz.*16-bit PCM.*mono/)).toBeVisible();
			await expect(panel.getByText(/The cost of a new upload is unknown/)).toBeVisible();
			if (journey === "pending") {
				await expect(panel.getByText(/Seed 0 selected.*no repeatability guarantee/)).toBeVisible();
				await expect(panel.getByText("Watermark is off.", { exact: true })).toBeVisible();
			}
			await panel.getByText("Outgoing request", { exact: true }).click();
			await expect(
				panel.getByText("1 upload · POST https://api.toapis.com/v1/uploads/audios", {
					exact: true,
				}),
			).toBeVisible();
			const askQueue = (data: unknown) =>
				ownerRequest(page).post(`${origin}${queuePath}`, { headers: { origin }, data });
			const reviewed = response.request().postDataJSON();
			const accepted = {
				...reviewed,
				token,
				batch: { ...reviewed.batch, terms: batch.terms, acceptUploadCost: true },
				acceptTerms: true,
				acceptUnknown: true,
			};
			accepted.draft.references[wavPosition - 1] = { kind: "file", stage };
			if (provisionalToken) {
				expect(preview).toMatchObject({
					resolution: "480p",
					aspect_ratio: "21:9",
					seed: 0,
					watermark: false,
				});
				expect(reviewed.draft.options).toMatchObject({ seed: 0, watermark: false });
				expect(JSON.parse((await panel.locator("pre").textContent()) ?? "{}")).toEqual(preview);
				const draft = {
					...accepted.draft,
					options: { ...accepted.draft.options, resolution: "720p" },
				};
				expect((await askQueue({ ...accepted, draft })).status()).toBe(400);
				const automatic = await askQueue({ ...accepted, whenReady: provisionalToken });
				expect(automatic.status()).toBe(409);
				expect(await automatic.json()).toMatchObject({
					error: "changed",
					categories: expect.arrayContaining(["disclosure"]),
				});
			}
			expect((await askQueue({ ...accepted, acceptUnknown: false })).status()).toBe(400);
			expect((await askQueue({ ...accepted, acceptTerms: undefined })).status()).toBe(400);
			expect(
				(
					await askQueue({
						...accepted,
						draft: {
							...accepted.draft,
							references: [`${image}changed`, ...accepted.draft.references.slice(1)],
						},
					})
				).status(),
			).toBe(400);
			const refusedUpload = await askQueue({
				...accepted,
				batch: { ...accepted.batch, acceptUploadCost: false },
			});
			expect(refusedUpload.status()).toBe(409);
			expect(fixture.requests).toHaveLength(preflight);
			await expect(queue).toBeDisabled();
			await transfer.check();
			await expect(queue).toBeDisabled();
			await total.check();
			await expect(queue).toBeDisabled();
			await expect(upload).not.toBeChecked();
			await upload.check();
			await expect(queue).toBeEnabled();
			if (journey === "refused") {
				const idle = await page.context().newPage();
				await idle.clock.install();
				await idle.goto(`${origin}/jobs`);
				await expect(idle.getByRole("region", { name: "Activity" })).toContainText(
					"Nothing in progress",
				);
				await expect(idle.getByRole("heading", { name: "No jobs yet" })).toBeVisible();
				let navigations = 0;
				idle.on("request", (request) => {
					if (request.isNavigationRequest() && request.frame() === idle.mainFrame()) navigations++;
				});
				const submitted = await askQueue(accepted);
				expect(submitted.status(), await submitted.text()).toBe(200);
				const { jobId } = await submitted.json();
				const report = idle.locator(`#job-${jobId}`).getByRole("link", { name: "Report problem" });
				await expect
					.poll(async () => {
						await idle.clock.fastForward(15_000);
						return report.count();
					})
					.toBe(1);
				await expect(idle).toHaveURL(`${origin}/jobs`);
				expect(navigations).toBe(0);
				await report.press("Enter");
				const preview = idle
					.getByRole("dialog", { name: "Provider support report" })
					.getByRole("textbox", { name: "Report preview" });
				await expect(preview).toHaveValue(
					/Provider: ToAPIs.*Last HTTP status: 403.*File: audio\/wav/su,
				);
				await expect(preview).not.toHaveValue(
					/private-name|private-WAV-marker|private-upload|private-image/u,
				);
				expect(sends).toEqual(["upload"]);
				await idle.close();
				return;
			}
			expect(queueRequests).toBe(0);
			expect(fixture.requests).toHaveLength(preflight);
			const queued = page.waitForResponse(
				(response) => new URL(response.url()).pathname === queuePath,
			);
			await queue.click();
			const submission = await queued;
			expect(submission.status()).toBe(200);
			expect(submission.request().postDataJSON()).toEqual(accepted);
			const { jobId } = await submission.json();
			await expect(panel.getByText(/Adds job 2 to this batch/)).toBeVisible();
			if (journey === "ready") {
				await expect.poll(() => sends).toEqual(["upload", "generation"]);
				await requestReview.click();
				await expect(panel).toContainText(
					"Slot 2 · Copy 1 · Reusing this upload · No expiry supplied by ToAPIs",
				);
				await expect(panel).toContainText("another upload needs fresh Review and consent");
				await expect(upload).toHaveCount(0);
				await expect(transfer).not.toBeChecked();
				await expect(total).not.toBeChecked();
				await expect(queue).toBeDisabled();
				await expect(transfer).toHaveAccessibleName(/let ToAPIs use the reviewed WAV/);
			}
			// Activity expands above the receipt as dispatch starts. Follow the link by keyboard.
			const receipt = panel.getByRole("link", { name: "View job", exact: true });
			await expect(receipt).toHaveAttribute("href", `/jobs/${jobId}`);
			await receipt.press("Enter");
			await expect(page).toHaveURL(`${origin}/jobs/${jobId}`);
			expect(queueRequests).toBe(1);
			const open = page.getByRole("link", { name: "Open saved video" });
			await expect(open).toBeVisible({ timeout: 25_000 });
			await expect(page.getByRole("list", { name: "File uploads" })).toContainText(
				"Audio reference · File uploaded",
			);
			await open.click();
			await expect(page).toHaveURL(/\/gallery\/[a-f0-9-]+$/);
			const gallery = page.url();
			expect(sends).toEqual(
				journey === "pending" ? ["upload", "upload", "generation"] : ["upload", "generation"],
			);
			await expect.poll(() => readdir(scratch)).toEqual([]);
			expect(fixture.requests.some(({ path }) => path === "/unexpected")).toBe(false);
			const count = fixture.requests.length;
			await server.stop();
			const { store } = await openDiagnosticStore(directory);
			if (!store) throw new Error("Missing upload diagnostics.");
			try {
				const events = await store.use((db) => db.page());
				const successes = events.filter(({ type }) => type === "upload.succeeded");
				expect(successes).toHaveLength(1);
				expect(successes[0]).toMatchObject({
					http: { method: "POST", endpoint: "https://api.toapis.com/v1/uploads/audios" },
					detail: {
						bytes: stage.size,
						mime: "audio/wav",
						position: wavPosition,
						retriesUsed: journey === "pending" ? 1 : 0,
					},
				});
				expect(JSON.stringify(events)).not.toMatch(
					/private-name|private-WAV-marker|private-upload|private-image/,
				);
			} finally {
				await store.close();
			}
			await fixture.stop();
			server = await startStudio(directory, port, false, fixture.env);
			await page.goto(gallery);
			await expect(await loadSavedVideo(page)).toBeVisible();
			const downloading = page.waitForEvent("download");
			await page.getByRole("link", { name: "Download video", exact: true }).click();
			expect(await readFile(await (await downloading).path())).toEqual(video);
			if (journey === "pending") {
				// The retry recovered, so this saved job's warning is available in the log.
				await page.goto(`${origin}/settings/diagnostics?job=${jobId}&report=latest`);
				const dialog = page.getByRole("dialog", { name: "Provider support report" });
				const close = dialog.getByRole("button", { name: "Close", exact: true });
				const preview = dialog.getByRole("textbox", { name: "Report preview" });
				await expect(close).toBeFocused();
				await expect(preview).toHaveValue(
					/Provider: ToAPIs.*Endpoint: https:\/\/api\.toapis\.com\/v1\/uploads\/audios.*Last HTTP status: 503.*File: audio\/wav/su,
				);
				await expect(preview).not.toHaveValue(
					/private-name|private-WAV-marker|private-upload|private-image/u,
				);
				await page.keyboard.press("Escape");
				await expect(page).not.toHaveURL(/[?&]report=/u);
				await expect(dialog).toHaveCount(0);
				await expect(page.getByRole("heading", { name: "Diagnostic log" })).toBeFocused();

				const row = page
					.getByRole("list", { name: "Diagnostic log" })
					.getByRole("listitem")
					.filter({
						has: page.getByRole("button", {
							name: /Attempt 1 of 6.*HTTP 503.*retry/u,
						}),
					});
				await expect(row).toBeVisible();
				await row.getByRole("button").press("Enter");
				const eventReport = row.getByRole("link", { name: "Report problem" });
				await eventReport.press("Enter");
				await expect(page).toHaveURL(/[?&]report=[a-f0-9-]+\.\d+$/u);
				await expect(close).toBeFocused();
				await expect(preview).toHaveValue(/Last HTTP status: 503/u);
				await dialog.getByRole("button", { name: "Add prompt" }).press("Enter");
				await dialog.getByRole("textbox", { name: "Paste a prompt" }).fill("WAV report draft");
				await expect(preview).toHaveValue(/WAV report draft/u);

				await page.goBack();
				await expect(dialog).toHaveCount(0);
				await page.goForward();
				await expect(close).toBeFocused();
				await expect(preview).not.toHaveValue(/WAV report draft/u);
				await expect(preview).toHaveValue(/Last HTTP status: 503/u);
				await close.press("Enter");
				await expect(eventReport).toBeFocused();
			}
			expect(fixture.requests).toHaveLength(count);
		} finally {
			release.resolve();
			await server?.stop();
			await fixture.stop();
			await rm(directory, { recursive: true, force: true });
		}
	});
}
