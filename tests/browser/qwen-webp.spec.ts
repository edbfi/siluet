import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { openInstallation } from "../../src/lib/server/db/installation";
import {
	qwenWebpKey,
	qwenWebpProfile,
	qwenWebpProfileHeader,
} from "../../src/lib/shared/image-studio/local-webp";
import { inventoryFreshMs, staleText } from "../../src/lib/shared/providers/inventory";
import { localFilenameMarker, localImageMarker } from "../fixtures/local-image";
import { localWebp } from "../fixtures/local-webp";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { uploadConsent } from "./edit-studio-fixture";
import { claimOwner, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

const taskId = "qwen-local-fixture";
const uploadSignature = "qwen-private-upload-signature";
const resultSignature = "qwen-private-result-signature";
const hosted = `https://files.example.org/reference.webp?sig=${uploadSignature}`;
const prompt = "Put a violet lamp on the shelf.";

async function composer(page: Page, origin: string, model = "qwen-image-3.0") {
	await page.goto(`${origin}/image`);
	await page.getByLabel("Model", { exact: true }).selectOption(`toapis:${model}`);
	await page.getByLabel("Operation", { exact: true }).selectOption("reference-image-edit");
	await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
	return page.getByLabel("Reference image 1", { exact: true });
}

async function setup(page: Page, studio: Awaited<ReturnType<typeof startStudio>>) {
	await expect.poll(studio.token).not.toBe("");
	await claimOwner(page, studio, crypto.randomUUID());
	const origin = studio.origin.origin;
	const response = await ownerRequest(page).post(`${origin}/settings/providers/toapis?/connect`, {
		headers: { origin, accept: "text/html" },
		form: { provider: "toapis", key: providerFixtureKeys.toapis },
	});
	expect(response.ok()).toBe(true);
	return origin;
}

const listing = () =>
	Response.json({
		success: true,
		object: "list",
		data: [{ id: qwenWebpKey.model }],
	});

test("Qwen Pro local WebP stays offline and unknown preparation profiles are refused", async ({
	page,
}) => {
	const directory = await createOwnerDirectory();
	const provider = startProviderFixtures((_, path) =>
		path === "/toapis/models" ? listing() : null,
	);
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		studio = await startStudio(directory, "0", false, provider.env);
		const origin = await setup(page, studio);
		const calls = provider.requests.length;
		const file = await composer(page, origin, "qwen-image-3.0-pro");
		const image = await localWebp(false, 384, 384);
		await file.setInputFiles({ name: image.name, mimeType: image.mimeType, buffer: image.buffer });
		const review = page.getByRole("region", { name: "Review request", exact: true });
		await expect(
			review.getByText("Other formats stay available for offline Review.", { exact: false }),
		).toBeVisible();
		const reply = await ownerRequest(page).post(`${origin}/image/files/${crypto.randomUUID()}`, {
			headers: {
				origin,
				"content-type": "application/octet-stream",
				[qwenWebpProfileHeader]: "unknown-webp-profile",
			},
			data: image.buffer,
		});
		expect(reply.status()).toBe(400);
		expect(provider.requests).toHaveLength(calls);
	} finally {
		await studio?.stop();
		await provider.stop();
		await rm(directory, { recursive: true, force: true });
	}
});

for (const scenario of [
	"cleaned",
	"original",
	"missing result link",
	"failed media transfer",
	"expired",
] as const) {
	const title = `Qwen local WebP ${scenario} uses one task and verifies the Gallery result`;
	const failedTransfer = scenario === "failed media transfer";
	const tag = failedTransfer ? "@server-timing" : [];
	test(title, { tag }, async ({ page }) => {
		const clean = scenario !== "original";
		const missingLink = scenario === "missing result link";
		// The production Save backoffs are 30 s and 120 s.
		test.setTimeout(failedTransfer ? 240_000 : 120_000);
		page.setDefaultTimeout(15_000);
		const result = await sharp({
			create: { width: 7, height: 11, channels: 3, background: "#625484" },
		})
			.png()
			.toBuffer();
		const resultUrl = `https://93.184.216.34/result/image?sig=${resultSignature}`;
		const directory = await createOwnerDirectory();
		const submissions: unknown[] = [];
		const uploads: FormData[] = [];
		const mediaStatuses: number[] = [];
		const statusPath = `/toapis/status/${taskId}`;
		const mediaPath = "/media/image";
		let statusReads = 0;
		let mediaAvailable = !failedTransfer;
		let offline = false;
		const provider = startProviderFixtures(async (request, path) => {
			if (offline) return new Response(null, { status: 503 });
			if (path === "/toapis/models" && request.method === "GET") return listing();
			if (path === "/toapis/upload" && request.method === "POST") {
				const parts = await request.formData();
				uploads.push(parts);
				const file = parts.get("file");
				if (!(file instanceof File)) return new Response(null, { status: 400 });
				if (scenario === "original" && uploads.length === 1)
					return Response.json({ error: { code: "rate_limit_exceeded" } }, { status: 429 });
				return Response.json({
					success: true,
					data: { id: "fixture-qwen-upload", url: hosted, mime_type: file.type, size: file.size },
				});
			}
			if (path === "/toapis/submit" && request.method === "POST") {
				submissions.push(await request.json());
				return Response.json({
					id: taskId,
					object: "generation.task",
					model: qwenWebpKey.model,
					status: "queued",
				});
			}
			if (path === statusPath && request.method === "GET") {
				const seconds = Math.floor(Date.now() / 1000);
				const files = ++statusReads === 1 && missingLink ? [] : [{ url: resultUrl }];
				return Response.json({
					id: taskId,
					object: "generation.task",
					model: qwenWebpKey.model,
					status: "completed",
					expires_at: seconds + (scenario === "expired" ? -60 : 30 * 86_400),
					result: { type: "image", data: files },
				});
			}
			if (
				path === mediaPath &&
				request.method === "GET" &&
				new URL(request.url).searchParams.get("sig") === resultSignature &&
				!request.headers.has("authorization") &&
				!request.headers.has("cookie")
			) {
				const response = mediaAvailable
					? new Response(result, { headers: { "content-type": "image/png" } })
					: new Response(null, { status: 503 });
				mediaStatuses.push(response.status);
				return response;
			}
			return null;
		});
		let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
		try {
			studio = await startStudio(directory, "0", false, provider.env);
			const origin = await setup(page, studio);
			if (scenario === "cleaned") {
				const { port } = studio.origin;
				await studio.stop();
				const db = await openInstallation(directory);
				try {
					await db.use((tx) =>
						tx.run(sql`UPDATE provider_inventory SET checked_at=${Date.now() - inventoryFreshMs}
							WHERE provider='toapis' AND scope='image'`),
					);
				} finally {
					await db.close();
				}
				studio = await startStudio(directory, port, false, provider.env);
			}
			const external: string[] = [];
			await page.route("**/*", (route) => {
				const url = new URL(route.request().url());
				if (url.origin === origin) return route.continue();
				external.push(url.href);
				return route.abort();
			});
			if (!clean) {
				const { revision } = await (
					await ownerRequest(page).get(`${origin}/settings/privacy/state`)
				).json();
				const setting = await ownerRequest(page).post(`${origin}/settings/privacy?/cleaning`, {
					headers: { origin, accept: "text/html" },
					form: { expectedRevision: String(revision) },
				});
				expect(setting.ok()).toBe(true);
			}
			const beforeReview = provider.requests.length;
			const file = await composer(page, origin);
			const image = await localWebp(clean, 384, 384);
			const [staged] = await Promise.all([
				page.waitForResponse(
					(reply) =>
						reply.url().startsWith(`${origin}/image/files/`) && reply.request().method() === "POST",
					{ timeout: 15_000 },
				),
				file.setInputFiles({
					name: image.name,
					mimeType: image.mimeType,
					buffer: image.buffer,
				}),
			]);
			expect(staged.request().headers()[qwenWebpProfileHeader]).toBe(qwenWebpProfile);
			expect(staged.ok()).toBe(true);
			await expect(file).toHaveAccessibleDescription(
				clean ? /Cleaned copy ready/ : /File checked · Not cleaned/,
			);
			const review = page.getByRole("region", { name: "Review request", exact: true });
			const signed = page.waitForResponse(
				(response) =>
					response.url() === `${origin}/image/file-review` &&
					response.request().method() === "POST",
			);
			await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
			const response = await signed;
			expect(response.ok()).toBe(true);
			const { files, quote } = await response.json();
			const expected = clean ? image.cleaned : image.buffer;
			expect(files[0].stage).toMatchObject({
				mime: "image/webp",
				size: expected.length,
				digest: createHash("sha256").update(expected).digest("hex"),
				transform: clean ? "none" : "original",
			});
			await expect(review.getByText(/WebP · /).first()).toBeVisible();
			await expect(
				review.getByText(
					"qwen-image-3.0 is verified on ToAPIs for local WebP using recording-provider fixtures.",
					{ exact: false },
				),
			).toBeVisible();
			expect(provider.requests).toHaveLength(beforeReview);
			const queue = review.getByRole("button", { name: "Queue 1 request" });
			await expect(queue).toBeDisabled();
			if (scenario === "cleaned") {
				await expect(review.getByText(staleText, { exact: true })).toBeVisible();
				const [checked] = await Promise.all([
					page.waitForResponse(
						(reply) =>
							reply.url() === `${origin}/providers/inventory` &&
							reply.request().method() === "POST",
					),
					review.getByRole("button", { name: "Check again: ToAPIs model access" }).press("Enter"),
				]);
				expect(await checked.json()).toMatchObject({ outcome: "recorded", ok: true });
				await expect(review.getByText(/^ToAPIs listed qwen-image-3\.0 /)).toBeVisible();
				expect(provider.requests.slice(beforeReview)).toEqual([
					{ path: "/toapis/models", method: "GET", key: providerFixtureKeys.toapis },
				]);
				await expect(queue).toBeDisabled();
			}
			await uploadConsent(page).check();
			await expect(queue).toBeDisabled();
			await review
				.getByRole("checkbox", {
					name:
						quote.status === "unknown"
							? "I accept the unknown cost of this request."
							: "I accept the edit estimate. The total cost is unknown.",
					exact: true,
				})
				.check();
			const queueUrl = `${origin}/image/file-queue`;
			const [queued] = await Promise.all([
				page.waitForResponse(
					(response) => response.url() === queueUrl && response.request().method() === "POST",
				),
				queue.press("Enter"),
			]);
			expect(queued.ok()).toBe(true);
			const { jobId } = await queued.json();
			expect(jobId).toEqual(expect.any(String));
			await viewQueuedJob(page, jobId);
			const job = page.getByRole("article");
			await expect(job).toHaveCount(1);
			const library = job.locator("[data-library]");
			const open = job.getByRole("link", { name: "Open saved image" });
			const statusGet = { path: statusPath, method: "GET", key: providerFixtureKeys.toapis };
			const mediaGet = { path: mediaPath, method: "GET", key: null };
			const resultRequests = () =>
				provider.requests.filter(
					({ path }) => path.startsWith("/toapis/status/") || path === mediaPath,
				);
			const failedGets = failedTransfer ? [mediaGet, mediaGet, mediaGet] : [];
			const failedStatuses = failedTransfer ? [503, 503, 503] : [];
			if (missingLink || failedTransfer) {
				await expect(library).toHaveText("Download failed", {
					timeout: failedTransfer ? 180_000 : 24_000,
				});
				await expect(open).toHaveCount(0);
				expect(resultRequests()).toEqual([statusGet, ...failedGets]);
				expect(mediaStatuses).toEqual(failedStatuses);
				mediaAvailable = true;
				await job.getByRole("button", { name: "Retry download" }).press("Enter");
			}
			if (scenario === "expired") {
				await expect(library).toHaveText("Not saved · the provider link has expired", {
					timeout: 24_000,
				});
				await expect(open).toHaveCount(0);
				expect(resultRequests()).toEqual([statusGet]);
				expect(mediaStatuses).toEqual([]);
			} else {
				await expect(open).toBeVisible({ timeout: 30_000 });
				await expect(library).toHaveText("Saved");
				await expect(open).toHaveAttribute("href", `/gallery/${encodeURIComponent(jobId)}`);
				const retryReads = missingLink || failedTransfer ? [statusGet] : [];
				expect(resultRequests()).toEqual([statusGet, ...failedGets, ...retryReads, mediaGet]);
				expect(mediaStatuses).toEqual([...failedStatuses, 200]);
			}

			const uploadAttempts = scenario === "original" ? 2 : 1;
			expect(uploads).toHaveLength(uploadAttempts);
			for (const form of uploads) {
				expect([...form.keys()]).toEqual(["file"]);
				const part = form.get("file");
				expect(part).toBeInstanceOf(File);
				if (!(part instanceof File)) throw new Error("Missing multipart file.");
				expect(part).toMatchObject({
					name: "reference.webp",
					type: "image/webp",
					size: expected.length,
				});
				expect(Buffer.from(await part.arrayBuffer())).toEqual(expected);
			}
			expect(submissions).toEqual([
				{
					model: "qwen-image-3.0",
					prompt,
					n: 1,
					disable_nsfw: false,
					size: "1:1",
					resolution: "2K",
					watermark: false,
					metadata: { prompt_extend: true },
					image_urls: [hosted],
				},
			]);
			expect(
				provider.requests.filter(
					({ method, path }) => method === "POST" && !path.startsWith("/dns/"),
				),
			).toEqual([
				...Array.from({ length: uploadAttempts }, () => ({
					path: "/toapis/upload",
					method: "POST",
					key: providerFixtureKeys.toapis,
				})),
				{ path: "/toapis/submit", method: "POST", key: providerFixtureKeys.toapis },
			]);
			for (const marker of [
				uploadSignature,
				resultSignature,
				localFilenameMarker,
				localImageMarker,
			]) {
				expect(await page.content()).not.toContain(marker);
				expect(studio.diagnostics()).not.toContain(marker);
				expect(
					JSON.stringify((await page.context().storageState({ indexedDB: true })).origins),
				).not.toContain(marker);
			}
			expect(provider.requests.some(({ path }) => path === "/unexpected")).toBe(false);
			if (scenario !== "expired") {
				const gallery = await open.getAttribute("href");
				offline = true;
				const requests = provider.requests.length;
				const port = studio.origin.port;
				await studio.stop();
				studio = undefined;
				studio = await startStudio(directory, port, false, provider.env);
				if (failedTransfer) {
					const replay = await ownerRequest(page).post(queueUrl, {
						headers: { origin },
						data: queued.request().postDataJSON(),
					});
					expect(replay.ok()).toBe(true);
					expect(await replay.json()).toEqual({ jobId });
					expect(provider.requests).toHaveLength(requests);
				}
				const removed = await ownerRequest(page).post(
					`${origin}/settings/providers/toapis?/remove`,
					{
						headers: { origin, accept: "text/html" },
						form: { provider: "toapis" },
					},
				);
				expect(removed.ok()).toBe(true);
				await page.goto(origin + gallery);
				await expect(page.getByText("PNG · ", { exact: false })).toBeVisible();
				const link = page.getByRole("link", { name: "Download image", exact: true });
				const [download] = await Promise.all([page.waitForEvent("download"), link.press("Enter")]);
				expect(download.suggestedFilename()).toMatch(/\.png$/);
				expect(await readFile(await download.path())).toEqual(result);
				expect(provider.requests).toHaveLength(requests);
			}
			expect(external).toEqual([]);
		} finally {
			await studio?.stop();
			await provider.stop();
			await rm(directory, { recursive: true, force: true });
		}
	});
}
