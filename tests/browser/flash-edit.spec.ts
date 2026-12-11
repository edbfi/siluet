import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { sql } from "drizzle-orm";
import { openInstallation } from "../../src/lib/server/db/installation";
import { flashEditOperation } from "../../src/lib/shared/media-catalog/registry";
import {
	flashSourceAcceptance,
	flashTotalAcceptance,
} from "../../src/lib/shared/video-studio/source-edit";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { seedanceProvider } from "../fixtures/seedance-provider";
import { startStudio } from "./built-studio";
import { claimOwner, ownerRequest } from "./owner-session";
import { seekThenPlay } from "./saved-video-playback";
import { test } from "./studio-test";

const { model } = flashEditOperation.key;
const host = "source-sentinel.example.com";
const source = `https://${host}/private/take.mp4?sig=flash-fixture#t=2`;
const prompt = "Turn the afternoon into a blue-hour dusk.";
const fixtureBuild = process.env.SILUET_FLASH_EDIT_FIXTURE_BUILD;

for (const width of [1100, 320]) {
	test(`Flash public edit keyboard journey at ${width}px`, async ({ page }) => {
		test.skip(
			!fixtureBuild,
			"Flash edit is held in production. Run the isolated qualification build.",
		);
		test.setTimeout(90_000);
		const directory = await createOwnerDirectory();
		const bytes = await readFile("tests/fixtures/video/h264-aac.mp4");
		const bodies: Record<string, unknown>[] = [];
		const fixture = startProviderFixtures(
			seedanceProvider(
				bytes,
				async (request) => {
					const body = await request.json();
					bodies.push(body);
					return body.client_business_id;
				},
				model,
			),
		);
		let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
		const external: string[] = [];
		try {
			studio = await startStudio(directory, "0", false, fixture.env, fixtureBuild);
			const { origin, port } = studio.origin;
			await page.setViewportSize({ width, height: 800 });
			await page.route("**/*", (route) => {
				const url = route.request().url();
				if (new URL(url).origin === origin) return route.continue();
				external.push(url);
				return route.abort();
			});
			await expect.poll(studio.token).not.toBe("");
			await claimOwner(page, studio, crypto.randomUUID());
			await ownerRequest(page).post(`${origin}/settings/providers/toapis?/connect`, {
				headers: { origin, accept: "text/html" },
				form: { provider: "toapis", key: providerFixtureKeys.restricted },
			});
			await page.goto(`${origin}/settings/providers/toapis/models`);
			await page.getByRole("button", { name: "Check again: video models" }).press("Enter");
			await expect(
				page.getByRole("region", { name: "Video models" }).getByRole("status"),
			).toContainText("for this key at");

			await page.goto(`${origin}/video?model=toapis:${model}`);
			const edit = page.getByRole("radio", { name: "Edit video" });
			await page.getByRole("radio", { name: /Create video|Text to video/ }).press("ArrowRight");
			await expect(edit).toBeChecked();
			await page.keyboard.press("Tab");
			const promptField = page.getByRole("textbox", { name: "Prompt" });
			await expect(promptField).toBeFocused();
			await page.keyboard.type(prompt);
			await page.keyboard.press("Tab");
			const sourceField = page.getByRole("textbox", { name: "Source clip" });
			await expect(sourceField).toBeFocused();
			await page.keyboard.type(source);
			expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
				true,
			);
			const review = page.getByRole("button", { name: "Review request" });
			const queue = page.getByRole("button", { name: "Queue 1 request" });
			const risk = page.getByRole("checkbox", { name: flashSourceAcceptance });
			const total = page.getByRole("checkbox", { name: flashTotalAcceptance });
			for (let i = 0; i < 2; i++) {
				const reply = page.waitForResponse(
					(response) => new URL(response.url()).pathname === "/video/review",
				);
				await review.press("Enter");
				const text = await (await reply).text();
				for (const secret of [source, "/private/", "sig=", "#t=2", prompt])
					expect(text).not.toContain(secret);
				expect(JSON.parse(text)).toMatchObject({
					frames: [`Source clip · ${host}`],
					access: { state: "listed" },
				});
				await expect(
					page.getByText("Edit video · Seedance 2.5 Flash · ToAPIs · MP4"),
				).toBeVisible();
				await expect(page.getByText(/ToAPIs chooses the framing for this edit/)).toBeVisible();
				await expect(
					page.getByText(/Gallery saves complete H.264\/AAC MP4 files up to 15 seconds/),
				).toBeVisible();
				await expect(risk).not.toBeChecked();
				await expect(total).not.toBeChecked();
				await expect(queue).toBeDisabled();
				const [first, second] = i === 0 ? [risk, total] : [total, risk];
				await first.press("Space");
				await expect(queue).toBeDisabled();
				await second.press("Space");
				await expect(queue).toBeEnabled();
				if (i === 0) {
					await sourceField.fill(source.replace("flash-fixture", "flash-fixture2"));
					await expect(queue).toHaveCount(0);
					await sourceField.fill(source);
				}
			}
			const reply = page.waitForResponse(
				(response) => new URL(response.url()).pathname === "/video/queue",
			);
			await queue.press("Enter");
			const { jobId } = await (await reply).json();
			const job = page.locator(`#job-${jobId}`);
			await expect(job.getByText(/^Edit video · Created/)).toBeVisible();
			await expect(job.getByRole("link", { name: "Open saved video" })).toBeVisible({
				timeout: 25_000,
			});
			expect(bodies).toEqual([
				{
					model,
					prompt,
					video_operation: "edit",
					duration: -1,
					aspect_ratio: "adaptive",
					resolution: "720p",
					generate_audio: true,
					output_format: "mp4",
					return_last_frame: false,
					disable_nsfw: false,
					video_with_roles: [{ url: source, role: "reference_video" }],
					client_business_id: expect.stringMatching(/^siluet-[a-f0-9-]{36}$/),
				},
			]);
			const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
			await studio.stop();
			const diagnostics = studio.diagnostics();
			studio = undefined;
			fixture.stop();
			const db = await openInstallation(directory);
			try {
				const rows = JSON.stringify(await db.use((tx) => tx.all(sql`SELECT * FROM image_job`)));
				for (const secret of [host, "take.mp4", "flash-fixture", "#t=2"]) {
					for (const content of [rows, diagnostics, storage]) expect(content).not.toContain(secret);
				}
			} finally {
				await db.close();
			}
			for (const name of await readdir(directory)) {
				if (!/^(?:studio|diagnostics)\.db(?:-(?:wal|shm))?$/.test(name)) continue;
				const data = await readFile(join(directory, name));
				for (const marker of [host, "take.mp4", "flash-fixture", "#t=2"])
					expect(data.includes(marker)).toBe(false);
			}
			studio = await startStudio(directory, port, false, fixture.env, fixtureBuild);
			await page.goto(`${origin}/gallery/${jobId}`);
			await seekThenPlay(page, page.getByLabel("Saved video playback"));
			const [file] = await Promise.all([
				page.waitForEvent("download"),
				page.getByRole("link", { name: "Download video" }).press("Enter"),
			]);
			expect(await readFile(await file.path())).toEqual(bytes);
			expect(external).toEqual([]);
			expect(
				fixture.requests.filter(
					({ path }) =>
						path === "/unexpected" || path.startsWith("/dns/") || path.includes("upload"),
				),
			).toEqual([]);
		} finally {
			await studio?.stop();
			fixture.stop();
			await rm(directory, { recursive: true, force: true });
		}
	});
}

test("production holds Flash edit while the neighboring text composer stays available", async ({
	page,
}) => {
	const directory = await createOwnerDirectory();
	const fixture = startProviderFixtures((_, path) =>
		path === "/toapis/video-models"
			? Response.json({ success: true, object: "list", data: [{ id: model }] })
			: null,
	);
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		studio = await startStudio(directory, "0", false, fixture.env);
		const { origin } = studio.origin;
		await expect.poll(studio.token).not.toBe("");
		await claimOwner(page, studio, crypto.randomUUID());
		await ownerRequest(page).post(`${origin}/settings/providers/toapis?/connect`, {
			headers: { origin, accept: "text/html" },
			form: { provider: "toapis", key: providerFixtureKeys.restricted },
		});
		await page.goto(`${origin}/video?model=toapis:${model}`);
		await expect(page.getByRole("textbox", { name: "Prompt" })).toBeVisible();
		await expect(page.getByRole("button", { name: "Review request" })).toBeVisible();
		await expect(page.getByRole("radio", { name: "Edit video" })).toHaveCount(0);
		const body = {
			operationKey: flashEditOperation.key,
			count: 1,
			retryLimit: 0,
			draft: {
				prompt,
				resolution: "720p",
				generate_audio: true,
				frames: [{ role: "reference_video", url: source }],
			},
			acceptTerms: true,
			acceptUnknown: true,
		};
		const session = ownerRequest(page);
		const options = { headers: { origin, "content-type": "application/json" }, data: body };
		const review = await session.post(`${origin}/video/review`, options);
		expect(review.status()).toBe(200);
		const terms = await review.json();
		expect(terms.blockers).toContain(
			"Queue requires current reviewed Flash edit evidence and offline qualification.",
		);
		const queue = await session.post(`${origin}/video/queue`, {
			...options,
			data: { ...body, token: terms.token },
		});
		expect(queue.status()).toBe(409);
		expect(fixture.requests.filter(({ method }) => method === "POST")).toEqual([]);
	} finally {
		await studio?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
	}
});
