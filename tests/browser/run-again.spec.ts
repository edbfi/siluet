import { randomUUID } from "node:crypto";
import { cp, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type APIResponse, expect, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import { openInstallation } from "../../src/lib/server/db/installation";
import { openPromptFile } from "../../src/lib/server/db/prompt-store";
import { providerStore } from "../../src/lib/server/db/provider-store";
import type { PromptDraft } from "../../src/lib/server/services/prompts/snapshot";
import { miniImageAudioKey } from "../../src/lib/shared/media-catalog/toapis-video-rows";
import { startupHeader } from "../../src/lib/shared/owner/startup";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { referencePng } from "../fixtures/reference-image";
import { startStudio } from "./built-studio";
import { claimOwner, signInOwner } from "./owner-session";
import { test } from "./studio-test";

const marker = "A lighthouse shining over dark water";
const batchPrompt = "Red sails beyond the lighthouse";
const videoPrompt = "Sunlight moves over the painted deck";
const secret = "PRIVATE_NEGATIVE_PROMPT_TEST";
const absent = "This job's prompt is no longer saved.";
const attach = "Attach the files or links again. Siluet doesn't keep them.";
const draft = (page: Page) => page.getByRole("textbox", { name: "Prompt", exact: true });
const again = (page: Page, id: string) =>
	page.locator(`#job-${id}`).getByRole("link", { name: "Run again" });
const reviewPath = /\/(image|video)\/(?:file-)?review$/;
const promptStatePath = "/jobs/prompts/state";
const queuePath = /\/(image|video)\/(?:file-)?queue$/;
const reviewed = (page: Page) =>
	page.waitForResponse((response) => reviewPath.test(new URL(response.url()).pathname));

async function holdResponse(page: Page, pattern: string) {
	const ready = Promise.withResolvers<APIResponse>();
	const release = Promise.withResolvers<void>();
	const settled = Promise.withResolvers<void>();
	await page.route(
		pattern,
		async (route) => {
			try {
				const response = await route.fetch();
				ready.resolve(response);
				await release.promise;
				await route.fulfill({ response });
			} catch (error) {
				// Navigation away can cancel an intercepted request.
				ready.reject(error);
			} finally {
				settled.resolve();
			}
		},
		{ times: 1 },
	);
	return { ready: ready.promise, release: release.resolve, settled: settled.promise };
}

const seedreamHistoryOptions = {
	"seedream-ratio": { resolution: "2K", aspect_ratio: "16:9" },
	"seedream-omitted": { resolution: "2K" },
	"seedream-invalid": { resolution: "2K", aspect_ratio: "wide" },
	"seedream-unsupported": { resolution: "2K", aspect_ratio: "7:5" },
	"seedream-conflicting-size": { size: "2304x1728", aspect_ratio: "16:9" },
} satisfies Record<string, PromptDraft["options"]>;

async function seed(directory: string, unavailable: boolean, seedreamHistory = false) {
	const now = Date.now();
	const quote = JSON.stringify({ status: "unknown", reason: "missing-feed", maxAttempts: 1 });
	const seedreamJobs = seedreamHistory ? Object.entries(seedreamHistoryOptions) : [];
	const db = await openInstallation(directory);
	try {
		const providers = providerStore(db);
		expect(await providers.save("poyo", providerFixtureKeys.poyo, now, true, 0)).toBe(true);
		if (seedreamHistory)
			expect(await providers.save("toapis", providerFixtureKeys.toapis, now, true, 0)).toBe(true);
		await db.use(async (tx) => {
			for (const [id] of seedreamJobs)
				await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,
					operation,created_at)
					VALUES (${id},'original-binding','toapis',1,${quote},'failed','doubao-seedream-5-5',
						'reference-image-edit',${now})`);
			await tx.run(sql`INSERT INTO image_batch(id,binding,provider,revision,model,operation,
				terms_digest,disclosure_version,quote,accepted_unknown,request_count,retry_limit,
				created_at,deadline,closed_reason,closed_at)
				VALUES ('batch','binding','poyo',1,'seedream-5.5','generate','terms','d4',${quote},
					1,5,1,${now},${now + 120_000},'finished',${now})`);
			for (const [id, state, slot, attempt, task] of [
				["failed-slot", "failed", 1, 1, "failed-task"],
				["successful-slot", "completed", 2, 1, "completed-task"],
				["uncertain-slot", "unknown", 3, 1, null],
				["early-failure", "failed", 4, 1, "early-task"],
				["successful-retry", "completed", 4, 2, "retried-task"],
			] as const)
				await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,
					operation,created_at,batch_id,slot,attempt,task_id)
					VALUES (${id},'binding','poyo',1,${quote},${state},'seedream-5.5','text-to-image',
						${now},'batch',${slot},${attempt},${task})`);
			for (const [id, state, provider, model, operation, video, skipped] of [
				["size", "failed", "poyo", "flux-3-klein", "text-to-image", null, null],
				["held", "failed", "toapis", "doubao-seedream-4-5", "text-to-image", null, null],
				["flare", "failed", "poyo", "gpt-image-2.6-flare", "text-to-image", null, null],
				["ratio", "rejected", "toapis", "minimax-h3-image", "text-to-image", null, null],
				["bria", "rejected", "poyo", "bria-rmbg-3.0", "image-background-removal", null, null],
				["video", "failed", "poyo", "wan2.5-text-to-video", "text-to-video", "terms", null],
				["frames", "rejected", "poyo", "h3-max", "first-frame-to-video", "terms", "cooldown"],
				[
					"mini-wav",
					"rejected",
					miniImageAudioKey.provider,
					miniImageAudioKey.model,
					miniImageAudioKey.operation,
					"terms",
					null,
				],
				["retired", "failed", "poyo", "retired-model", "text-to-image", null, null],
				["complete", "completed", "poyo", "flux-3-klein", "text-to-image", null, null],
				["uncertain", "unknown", "poyo", "flux-3-klein", "text-to-image", null, null],
				["pending", "waiting", "poyo", "flux-3-klein", "text-to-image", null, null],
				["missing", "rejected", "poyo", "flux-3-klein", "text-to-image", null, null],
			] as const)
				await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,
					operation,created_at,video_terms,skipped)
					VALUES (${id},'original-binding',${provider},1,${quote},${state},${model},${operation},
						${now},${video},${skipped})`);
		});
	} finally {
		await db.close();
	}

	const folder = join(directory, "prompts");
	if (unavailable) {
		await mkdir(folder, { mode: 0o700 });
		await writeFile(join(folder, "0.db"), "damaged store", { mode: 0o600 });
		return;
	}
	const store = await openPromptFile(folder, 0, { create: true });
	if (!store) throw new Error("Missing prompt store.");
	const save = (
		claimId: string,
		studio: "image" | "video",
		prompt: string | null,
		model: string,
		options: PromptDraft["options"],
		operation = "text-to-image",
		text: PromptDraft["text"] = {},
		provider = "poyo",
	) =>
		store.insert({
			claimId,
			savedAt: now,
			studio,
			prompt,
			draft: JSON.stringify({
				v: 1,
				provider,
				model,
				operation,
				options,
				text,
			} satisfies PromptDraft),
		});
	try {
		for (const [id, options] of seedreamJobs)
			await save(
				id,
				"image",
				marker,
				"doubao-seedream-5-5",
				options,
				"reference-image-edit",
				{},
				"toapis",
			);
		const size = { size: "2048x1536", resolution: "2K", output_format: "png", n: 2 };
		await save("size", "image", marker, "flux-3-klein", { ...size, output_format: "unknown" });
		await save("flare", "image", marker, "gpt-image-2.6-flare", {
			size: "1:1",
			resolution: "1K",
			background: "obsolete",
			output_compression: 27,
			output_format: "jpeg",
		});
		await save(
			"ratio",
			"image",
			marker,
			"minimax-h3-image",
			{
				aspect_ratio: "7:5",
				resolution: "2K",
				output_format: "jpeg",
				disable_prompt_enhanced: false,
				aigc_watermark: false,
				n: 3,
			},
			"text-to-image",
			{},
			"toapis",
		);
		await save("bria", "image", null, "bria-rmbg-3.0", {}, "image-background-removal");
		await save(
			"video",
			"video",
			videoPrompt,
			"wan2.5-text-to-video",
			{ aspect_ratio: "1920*1080", duration: 5, seed: 420 },
			"text-to-video",
			{ negative_prompt: secret },
		);
		await save(
			"frames",
			"video",
			videoPrompt,
			"h3-max",
			{ duration: 5, resolution: "768p" },
			"first-frame-to-video",
		);
		await save(
			"mini-wav",
			"video",
			videoPrompt,
			miniImageAudioKey.model,
			{
				duration: 7,
				resolution: "720p",
				aspect_ratio: "16:9",
				generate_audio: false,
				seed: 0,
				watermark: false,
			},
			miniImageAudioKey.operation,
			{},
			miniImageAudioKey.provider,
		);
		await save("held", "image", marker, "doubao-seedream-4-5", {}, "text-to-image", {}, "toapis");
		await save("retired", "image", marker, "retired-model", size);
		await save("batch", "image", batchPrompt, "seedream-5.5", {
			size: "4:3",
			resolution: "1K",
			background: "opaque",
			output_format: "png",
		});
		for (const id of ["complete", "uncertain", "pending", "failed-slot"])
			await save(id, "image", "Ineligible draft marker", "flux-3-klein", size);
	} finally {
		await store.close();
	}
}

async function withStudio(
	page: Page,
	run: (
		origin: string,
		directory: string,
		stop: () => Promise<void>,
		password: string,
	) => Promise<void>,
	{ unavailable = false, seedreamHistory = false } = {},
) {
	const directory = await createOwnerDirectory();
	const provider = startProviderFixtures();
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		studio = await startStudio(directory, "0", false, provider.env);
		const password = randomUUID();
		await claimOwner(page, studio, password);
		await studio.stop();
		await seed(directory, unavailable, seedreamHistory);
		// Sign in on a new listener so Firefox can't reuse a connection to the stopped server.
		studio = await startStudio(directory, "0", false, provider.env);
		const { origin } = studio.origin;
		await signInOwner(page, origin, password);
		await run(
			origin,
			directory,
			async () => {
				await studio?.stop();
			},
			password,
		);
		expect(studio.diagnostics()).not.toContain(secret);
		expect(studio.diagnostics()).not.toContain(marker);
		expect(provider.requests.filter(({ method }) => method === "POST")).toEqual([]);
	} finally {
		await studio?.stop();
		await provider.stop();
		await rm(directory, { recursive: true, force: true });
	}
}

test("Run again fills editable options, strips the URL, and requires a fresh Review", async ({
	page,
}) => {
	await withStudio(page, async (origin, directory, stop) => {
		const writes: string[] = [];
		page.on("request", (request) => {
			const path = new URL(request.url()).pathname;
			if (reviewPath.test(path) || queuePath.test(path)) writes.push(path);
		});
		await page.goto(`${origin}/jobs`);
		const link = again(page, "size");
		await expect(link).toHaveAccessibleDescription("flux-3-klein · Poyo.ai");
		const loaded = page.waitForResponse(
			(response) =>
				response.url().includes("/image/__data.json") && response.url().includes("from=size"),
		);
		const confirmed = page.waitForResponse(
			(response) => new URL(response.url()).pathname === promptStatePath,
		);
		await link.press("Enter");
		const data = await loaded;
		expect(data.headers()["cache-control"]).toBe("private, no-store");
		expect(await data.text()).toContain(marker);
		for (const path of ["/image/__data.json?from=size", promptStatePath]) {
			for (const authorization of [undefined, "Bearer invalid-fixture"]) {
				const denied = await page.request.get(origin + path, {
					headers: authorization ? { authorization } : {},
				});
				expect(denied.status()).toBe(401);
				expect(denied.headers()["www-authenticate"]).toBe(
					authorization ? 'Bearer error="invalid_token"' : "Bearer",
				);
				expect(denied.headers()["cache-control"]).toBe("private, no-store");
				expect(denied.headers()[startupHeader]).toBeUndefined();
				expect(await denied.text()).not.toContain(marker);
			}
		}
		const live = await confirmed;
		expect(live.headers()["cache-control"]).toBe("private, no-store");
		const state = await live.json();
		expect(state).toEqual({ enabled: true, revision: 0, startupId: expect.any(String) });
		expect(live.headers()[startupHeader]).toBe(state.startupId);
		expect(data.headers()[startupHeader]).toBe(state.startupId);
		expect(await data.text()).toContain(state.startupId);
		await expect(page).toHaveURL(`${origin}/image`);
		await expect(draft(page)).toHaveValue(marker);
		await expect(page.getByLabel("Custom size (WIDTHxHEIGHT)")).toHaveValue("2048x1536");
		await expect(page.getByRole("spinbutton", { name: "Images" })).toHaveValue("2");
		await expect(page.getByText("Some options changed back to their defaults.")).toBeVisible();
		const queue = page.getByRole("button", { name: "Queue 1 request" });
		await expect(queue).toBeDisabled();
		expect(writes).toEqual([]);

		await draft(page).fill(`${marker}, edited`);
		const fresh = reviewed(page);
		await page.getByRole("button", { name: "Review request", exact: true }).click();
		const response = await fresh;
		expect(response.ok()).toBe(true);
		const terms = await response.json();
		expect(terms.token.split(".")[0]).toMatch(/^[a-f0-9-]{36}$/);
		expect(terms.quote.maxAttempts).toBe(1);
		await page.getByRole("tab", { name: "Outgoing request" }).click();
		const json = await page.getByRole("region", { name: "JSON request body" }).textContent();
		expect(JSON.parse(json ?? "")).toMatchObject({
			input: {
				prompt: `${marker}, edited`,
				size: "2048x1536",
				n: 2,
				output_format: "png",
			},
		});
		expect(writes).toEqual(["/image/review"]);
		await page.reload();
		await expect(draft(page)).toHaveValue("");

		await page.goto(`${origin}/image?from=ratio`);
		await expect(page).toHaveURL(`${origin}/image`);
		await expect(page.getByLabel("Custom aspect ratio (W:H)")).toHaveValue("7:5");
		await expect(page.getByRole("spinbutton", { name: "Images" })).toHaveValue("3");
		await expect(page.getByRole("link", { name: "Connect ToAPIs in Settings" })).toBeVisible();

		await page.goto(`${origin}/image?from=flare`);
		await expect(page).toHaveURL(`${origin}/image`);
		await expect(page.getByLabel("Output format", { exact: true })).toHaveValue("jpeg");
		await expect(page.getByLabel("Output compression (optional)")).toHaveValue("27");
		await expect(page.getByText("Some options changed back to their defaults.")).toBeVisible();

		await page.goto(`${origin}/image?from=retired`);
		await expect(draft(page)).toHaveValue(marker);
		await expect(
			page.getByText("This model is no longer available. Your prompt is filled in."),
		).toBeVisible();
		await page.goto(`${origin}/image?from=bria`);
		await expect(page.getByText(attach, { exact: true })).toBeVisible();
		await expect(page.locator("input[type=file]")).toHaveCount(1);
		expect(
			await page
				.locator("input[type=file]")
				.evaluate((input: HTMLInputElement) => input.files?.length),
		).toBe(0);
		expect(writes).toEqual(["/image/review"]);
		expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(
			marker,
		);

		await stop();
		const db = await openInstallation(directory);
		try {
			const job = await db.use((tx) =>
				tx.get(sql`SELECT id,binding,state FROM image_job WHERE id='size'`),
			);
			expect(job).toEqual({ id: "size", binding: "original-binding", state: "failed" });
		} finally {
			await db.close();
		}
	});
});

async function revisitImage(page: Page, origin: string) {
	await page.getByRole("link", { name: "Gallery", exact: true }).click();
	await expect(page).toHaveURL(`${origin}/gallery`);
	await page.goBack();
	await expect(page).toHaveURL(`${origin}/image`);
}

const seedreamRatio = (page: Page) =>
	page.getByRole("combobox", { name: "Aspect ratio", exact: true });
const matchSquare = (page: Page) =>
	page.getByRole("button", { name: "Use 1:1, closest to 1 × 1", exact: true });

async function attachSquareReference(page: Page) {
	const file = page.getByLabel("Reference image 1", { exact: true });
	await file.setInputFiles({ name: "square.png", mimeType: "image/png", buffer: referencePng });
	await expect(file).toHaveAccessibleDescription(/Cleaned copy ready|Original checked/);
}

test("Run again keeps a held Seedream prompt editable until a model is chosen", async ({
	page,
}) => {
	await withStudio(page, async (origin) => {
		await page.goto(`${origin}/jobs`);
		await again(page, "held").click();
		const model = page.getByLabel("Model", { exact: true });
		await expect(model).toHaveValue("toapis:doubao-seedream-4-5");
		await expect(draft(page)).toHaveValue(marker);
		const review = page.getByRole("button", { name: "Review request", exact: true });
		const edited = `${marker}, edited`;
		await draft(page).fill(edited);
		await expect(review).toHaveCount(0);
		await model.selectOption("seedream-5.5");
		await expect(draft(page)).toHaveValue(edited);
		const fresh = reviewed(page);
		await review.click();
		expect((await fresh).ok()).toBe(true);
		await page.goBack();
		await expect(again(page, "held")).toBeVisible();
	});
});

test("Run again keeps the saved ToAPIs Seedream ratio through reattachment and fresh Review", async ({
	page,
}) => {
	await withStudio(
		page,
		async (origin) => {
			await page.goto(`${origin}/jobs`);
			await again(page, "seedream-ratio").click();
			await expect(page.getByText(attach, { exact: true })).toBeVisible();
			const ratio = seedreamRatio(page);
			await expect(ratio).toHaveValue("16:9");
			await expect(matchSquare(page)).toHaveCount(0);
			await attachSquareReference(page);
			await expect(ratio).toHaveValue("16:9");
			const match = matchSquare(page);
			await expect(match).toBeVisible();

			await page.route("**/image/file-review", (route) => route.continue());
			const queue = page.getByRole("button", { name: "Queue 1 request" });
			const review = async (choice: string) => {
				await expect(queue).toBeDisabled();
				const received = reviewed(page);
				await page.getByRole("button", { name: "Review request", exact: true }).click();
				const response = await received;
				expect(new URL(response.url()).pathname).toBe("/image/file-review");
				expect(response.ok()).toBe(true);
				expect(response.request().postDataJSON()).toMatchObject({
					operationKey: {
						provider: "toapis",
						model: "doubao-seedream-5-5",
						operation: "reference-image-edit",
					},
					draft: {
						prompt: marker,
						options: { resolution: "2K", toapisRatio: choice },
						references: [{ kind: "file", stage: expect.any(Object) }],
					},
					acceptUnknown: false,
				});
				const { token } = await response.json();
				expect(token).toEqual(expect.any(String));
				return token;
			};
			const savedReview = await review("16:9");
			await match.press("Enter");
			await expect(ratio).toBeFocused();
			await expect(ratio).toHaveValue("1:1");
			await expect(match).toHaveCount(0);
			expect(await review("1:1")).not.toBe(savedReview);
		},
		{ seedreamHistory: true },
	);
});

test("Run again lets ToAPIs Seedream match when history has no usable ratio", async ({ page }) => {
	await withStudio(
		page,
		async (origin) => {
			for (const id of [
				"seedream-omitted",
				"seedream-invalid",
				"seedream-unsupported",
				"seedream-conflicting-size",
			]) {
				await test.step(id, async () => {
					await page.goto(`${origin}/jobs`);
					await again(page, id).click();
					await expect(page.getByText(attach, { exact: false })).toBeVisible();
					const ratio = seedreamRatio(page);
					await expect(ratio).toHaveValue("");
					await attachSquareReference(page);
					await expect(ratio).toHaveValue("1:1");
					await expect(matchSquare(page)).toHaveCount(0);
				});
			}
		},
		{ seedreamHistory: true },
	);
});

test("an ordinary ToAPIs Seedream draft remembers its manual ratio across navigation", async ({
	page,
}) => {
	await withStudio(
		page,
		async (origin) => {
			await page.goto(`${origin}/image`);
			const toapis = page.getByRole("radio", { name: "ToAPIs", exact: true });
			const operation = page.getByLabel("Operation", { exact: true });
			await toapis.check();
			await operation.selectOption("edit");
			const ratio = seedreamRatio(page);
			await expect(ratio).toHaveValue("");
			await ratio.selectOption("4:3");
			await revisitImage(page, origin);
			await expect(ratio).toHaveValue("4:3");
			await attachSquareReference(page);
			await expect(ratio).toHaveValue("4:3");
			await expect(matchSquare(page)).toBeVisible();

			await operation.selectOption("generate");
			await expect(ratio).toHaveValue("");
			await operation.selectOption("edit");
			await expect(ratio).toHaveValue("4:3");
			await page.getByRole("radio", { name: "Poyo.ai", exact: true }).check();
			await expect(page.getByRole("button", { name: "Follow references" })).toHaveAttribute(
				"aria-pressed",
				"true",
			);
			await toapis.check();
			await attachSquareReference(page);
			await expect(ratio).toHaveValue("4:3");
			await matchSquare(page).click();

			await revisitImage(page, origin);
			await expect(ratio).toHaveValue("1:1");
			await page.getByRole("button", { name: "Remove reference image 1" }).click();
			await expect(ratio).toHaveValue("");
		},
		{ seedreamHistory: true },
	);
});

test("Review and its acknowledgement leave the ordinary Image draft in place", async ({ page }) => {
	await withStudio(page, async (origin) => {
		const ordinary = "Ongoing Image draft before opening Jobs";
		await page.goto(`${origin}/image`);
		await draft(page).fill(ordinary);
		await page.getByRole("link", { name: "Jobs", exact: true }).click();
		await again(page, "flare").click();
		await expect(draft(page)).toHaveValue(marker);

		const review = page.getByRole("region", { name: "Review request", exact: true });
		await review.getByRole("tab", { name: "Outgoing request" }).click();
		await review.getByRole("region", { name: "JSON request body" }).focus();
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		await expect(queue).toBeDisabled();
		const received = reviewed(page);
		await review.getByRole("button", { name: "Review request", exact: true }).click();
		expect((await received).ok()).toBe(true);
		await review.getByRole("checkbox", { name: /enable_safety_checker/ }).check();
		await expect(queue).toBeEnabled();

		await revisitImage(page, origin);
		await expect(draft(page)).toHaveValue(ordinary);
	});
});

test("Image batch controls leave the ordinary draft in place, and request edits persist", async ({
	page,
}) => {
	await withStudio(page, async (origin) => {
		const ordinary = "Ongoing Image draft before opening batch history";
		await page.goto(`${origin}/image`);
		await draft(page).fill(ordinary);
		const openBatchDraft = async () => {
			await page.getByRole("link", { name: "Jobs", exact: true }).click();
			await again(page, "batch").first().click();
			await expect(draft(page)).toHaveValue(batchPrompt);
		};
		await openBatchDraft();
		await page.getByRole("tab", { name: "Batch" }).click();
		await page.getByLabel("Batch count").selectOption("2");
		await page.getByLabel("Additional attempts per request").selectOption("1");
		await expect(page.getByRole("button", { name: "Queue 2 requests" })).toBeDisabled();
		await revisitImage(page, origin);
		await expect(draft(page)).toHaveValue(ordinary);

		await openBatchDraft();
		const ratio = page.getByRole("button", { name: "16:9", exact: true });
		await ratio.click();
		await revisitImage(page, origin);
		await expect(draft(page)).toHaveValue(batchPrompt);
		await expect(ratio).toHaveAttribute("aria-pressed", "true");
	});
});

test("an Image reference becomes part of the ordinary draft when attached", async ({ page }) => {
	await withStudio(page, async (origin) => {
		const ordinary = "Ongoing Image draft before opening an edit from Jobs";
		await page.goto(`${origin}/image`);
		await draft(page).fill(ordinary);
		const openReference = async () => {
			await page.getByRole("link", { name: "Jobs", exact: true }).click();
			await again(page, "bria").click();
			await expect(page.getByText(attach, { exact: false })).toBeVisible();
			await page.getByText("Use a URL", { exact: true }).click();
			return page.getByRole("textbox", { name: /HTTP or HTTPS URL/ });
		};
		await (await openReference()).fill("https://images.example.com/candidate.png");
		await revisitImage(page, origin);
		await expect(draft(page)).toHaveValue(ordinary);

		const url = await openReference();
		await url.fill("https://images.example.com/reference.png");
		await url.press("Enter");
		const reference = page.getByText("images.example.com (URL hidden)", { exact: true });
		await expect(reference).toBeVisible();
		await revisitImage(page, origin);
		await expect(reference).toBeVisible();
		await page.getByRole("button", { name: "Remove reference image 1", exact: true }).click();
		await revisitImage(page, origin);
		await expect(page.getByLabel("Model", { exact: true })).toHaveValue("poyo:bria-rmbg-3.0");
		await expect(reference).toHaveCount(0);
	});
});

test("batch requests use the final outcome, and video restores text without media", async ({
	page,
}) => {
	await withStudio(page, async (origin) => {
		await page.goto(`${origin}/jobs`);
		const batch = again(page, "batch");
		await expect(batch).toHaveCount(2);
		await expect(batch.nth(0)).toHaveAttribute("href", "/image?from=batch&slot=1");
		await expect(batch.nth(1)).toHaveAttribute("href", "/image?from=batch&slot=5");
		await expect(batch.nth(0)).toHaveAccessibleDescription(
			"Seedream 5.5 batch · Poyo.ai Request 1 · Failed",
		);
		await expect(again(page, "failed-slot")).toHaveCount(0);
		for (const id of ["complete", "uncertain", "pending", "missing"])
			await expect(again(page, id)).toHaveCount(0);
		await batch.nth(1).click();
		await expect(page).toHaveURL(`${origin}/image`);
		await expect(draft(page)).toHaveValue(batchPrompt);
		const fresh = reviewed(page);
		await page.getByRole("button", { name: "Review request", exact: true }).click();
		const response = await fresh;
		expect(response.ok()).toBe(true);
		expect((await response.json()).quote.maxAttempts).toBe(1);
		await page.getByRole("tab", { name: "Outgoing request" }).click();
		const json = await page.getByRole("region", { name: "JSON request body" }).textContent();
		expect(JSON.parse(json ?? "")).toMatchObject({
			input: { prompt: batchPrompt, size: "4:3", resolution: "1K" },
		});
		await page.goBack();
		await expect(batch).toHaveCount(2);
		await page.goForward();
		await expect(page).toHaveURL(`${origin}/image`);

		for (const route of [
			"/image?from=batch&slot=4",
			"/image?from=failed-slot",
			"/image?from=complete",
			"/image?from=uncertain",
			"/image?from=pending",
			"/image?from=size&slot=1",
			"/video?from=size",
			"/video?from=batch&slot=1",
			"/image?from=video",
		]) {
			await page.goto(origin + route);
			await expect(page.getByText(absent, { exact: true })).toBeVisible();
			await expect(draft(page)).toHaveValue("");
		}

		await page.goto(`${origin}/jobs`);
		await again(page, "video").click();
		await expect(page).toHaveURL(`${origin}/video`);
		await expect(draft(page)).toHaveValue(videoPrompt);
		await expect(page.getByLabel(/Negative prompt/i)).toHaveValue(secret);
		await expect(page.getByRole("textbox", { name: "Seed (optional)" })).toHaveValue("420");
		const freshVideo = reviewed(page);
		await page.getByRole("button", { name: "Review request" }).click();
		const videoReview = await freshVideo;
		expect(videoReview.ok()).toBe(true);
		expect((await videoReview.json()).token.split(".")[0]).toMatch(/^[a-f0-9-]{36}$/);
		await page.goto(`${origin}/jobs`);
		await again(page, "frames").click();
		await expect(page).toHaveURL(`${origin}/video`);
		await expect(draft(page)).toHaveValue(videoPrompt);
		await expect(page.getByText(attach, { exact: true })).toBeVisible();
		await expect(page.getByRole("textbox", { name: "Starting frame", exact: true })).toHaveValue(
			"",
		);
		expect(
			await page
				.getByLabel("Starting frame file")
				.evaluate((input: HTMLInputElement) => input.files?.length),
		).toBe(0);
		await expect(page.getByRole("button", { name: "Review request" })).toBeDisabled();
	});
});

test("a Mini WAV claim prefills its operation with empty media slots and no Review", async ({
	page,
}) => {
	await withStudio(page, async (origin) => {
		const requests: string[] = [];
		page.on("request", (request) => {
			const { pathname } = new URL(request.url());
			if (reviewPath.test(pathname) || queuePath.test(pathname) || pathname.includes("/files/"))
				requests.push(pathname);
		});
		await page.goto(`${origin}/jobs`);
		await again(page, "mini-wav").click();
		await expect(page).toHaveURL(`${origin}/video`);
		await expect(draft(page)).toHaveValue(videoPrompt);
		await expect(page.getByRole("radio", { name: "Guide with images and audio" })).toBeChecked();
		await expect(page.getByRole("combobox", { name: "Duration" })).toHaveValue("7");
		await expect(page.getByRole("textbox", { name: "Seed (optional)", exact: true })).toHaveValue(
			"0",
		);
		await expect(page.getByRole("combobox", { name: "Watermark" })).toHaveValue("false");
		await expect(page.getByText(attach, { exact: true })).toBeVisible();
		const media = page.getByRole("group", { name: "Reference images and audio", exact: true });
		await expect(media.getByRole("textbox", { name: "Reference image", exact: true })).toHaveValue(
			"",
		);
		await expect(media.getByRole("textbox", { name: "Audio reference", exact: true })).toHaveValue(
			"",
		);
		await expect(page.getByRole("button", { name: "Review request" })).toBeDisabled();
		expect(requests).toEqual([]);
	});
});

for (const action of ["prompts", "offer"]) {
	test(`Jobs clears a deleted prompt after a lost ${action} reply and slow recovery`, async ({
		page,
		context,
	}) => {
		// Isolate the deletion notice from visibility-triggered Jobs reloads.
		await page.addInitScript(() => {
			document.addEventListener("visibilitychange", (event) => event.stopImmediatePropagation());
		});
		await withStudio(page, async (origin) => {
			await page.goto(`${origin}/jobs`);
			const job = page.locator("#job-size");
			await job.getByText("Show full prompt", { exact: true }).click();
			await expect(job.locator("details").getByText(marker, { exact: true })).toBeVisible();
			await expect(again(page, "size")).toBeVisible();

			const privacy = await context.newPage();
			try {
				await privacy.goto(`${origin}/settings/privacy${action === "offer" ? "?offer" : ""}`);
				await privacy.getByRole("switch", { name: "Save prompts" }).click();
				if (action === "offer")
					await privacy.getByRole("button", { name: "Continue to studio" }).click();
				const confirm = privacy.getByRole("button", { name: "Turn off and delete" });
				await expect(confirm).toBeVisible();
				await privacy.route(`**/settings/privacy?/${action}`, async (route) => {
					expect((await route.fetch()).status()).toBe(200);
					await route.abort();
				});
				const recovery = await holdResponse(privacy, "**/settings/privacy/state");
				try {
					await confirm.click();
					expect((await (await recovery.ready).json()).prompts.enabled).toBe(false);
					// Keep the successful recovery read in flight beyond the former two-second cutoff.
					await new Promise((resolve) => setTimeout(resolve, 2400));
				} finally {
					recovery.release();
				}
				await recovery.settled;
				await expect(job.getByText("Prompt not saved.", { exact: true })).toBeVisible();
				await expect(job.locator("details")).toHaveCount(0);
				await expect(again(page, "size")).toHaveCount(0);
			} finally {
				await privacy.close();
			}
		});
	});
}

for (const [studio, id, prompt] of [
	["image", "batch", batchPrompt],
	["video", "frames", videoPrompt],
] as const) {
	test(`the ${studio} skip link preserves a pending Run again draft`, async ({ page }) => {
		await withStudio(page, async (origin) => {
			await page.goto(`${origin}/jobs`);
			const reads: string[] = [];
			const writes: string[] = [];
			page.on("request", (request) => {
				const url = new URL(request.url());
				if (
					url.pathname === promptStatePath ||
					url.searchParams.has("from") ||
					url.searchParams.has("slot")
				)
					reads.push(url.pathname);
				if (request.method() !== "GET" && url.pathname.startsWith(`/${studio}/`))
					writes.push(url.pathname);
			});
			const validation = await holdResponse(page, `**${promptStatePath}`);
			const composer = `${origin}/${studio}`;
			const skip = page.getByRole("link", { name: "Skip to workspace" });
			const main = page.getByRole("main");
			try {
				await again(page, id).first().click();
				expect(await (await validation.ready).json()).toMatchObject({ enabled: true, revision: 0 });
				await expect(page).toHaveURL(composer);
				await expect(draft(page)).toHaveValue("");
				await skip.press("Enter");
				await expect(page).toHaveURL(`${composer}#workspace-main`);
				await expect(main).toBeFocused();
			} finally {
				validation.release();
			}
			await validation.settled;
			await expect(draft(page)).toHaveValue(prompt);
			await expect(main).toBeFocused();
			await expect(page).toHaveURL(`${composer}#workspace-main`);

			await page.goBack();
			await expect(page).toHaveURL(composer);
			await expect(draft(page)).toHaveValue(prompt);
			await page.goForward();
			await expect(page).toHaveURL(`${composer}#workspace-main`);
			await expect(draft(page)).toHaveValue(prompt);
			await page.reload();
			await expect(page).toHaveURL(`${composer}#workspace-main`);
			await expect(draft(page)).toHaveValue("");
			expect(reads).toEqual([`/${studio}/__data.json`, promptStatePath]);
			expect(writes).toEqual([]);
		});
	});

	test(`a consumed ${studio} claim leaves browser history without waiting for page data`, async ({
		page,
	}) => {
		await withStudio(page, async (origin) => {
			await page.goto(`${origin}/jobs`);
			const manual = studio === "image" ? "My ongoing Image Studio draft" : "";
			if (manual) {
				await page.getByRole("link", { name: "Image Studio", exact: true }).click();
				await draft(page).fill(manual);
				await page.getByRole("link", { name: "Jobs", exact: true }).click();
			}
			const claims: string[] = [];
			const checks: string[] = [];
			page.on("request", (request) => {
				const url = new URL(request.url());
				if (url.pathname === `/${studio}/__data.json` && url.searchParams.has("from"))
					claims.push(url.searchParams.get("from") ?? "");
				if (url.pathname === promptStatePath) checks.push(request.url());
			});
			const claim = await holdResponse(page, `**/${studio}/__data.json?from=${id}*`);
			const release = Promise.withResolvers<void>();
			let saved: APIResponse | undefined;
			await page.route(
				(url) => url.pathname === `/${studio}/__data.json` && !url.searchParams.has("from"),
				async (route) => {
					await release.promise;
					// Even a cached payload that still has prefill data can't apply at the clean URL.
					if (saved) await route.fulfill({ response: saved }).catch(() => {});
					else await route.continue().catch(() => {});
				},
			);
			try {
				await again(page, id).first().click();
				saved = await claim.ready;
				expect(await saved.text()).toContain(prompt);
				claim.release();
				await expect(draft(page)).toHaveValue(prompt);
				// Leave on the next action after prefill, while a cleanup fetch would still be held.
				expect.soft(page.url()).toBe(`${origin}/${studio}`);
				await page.getByRole("link", { name: "Gallery", exact: true }).click();
				await expect(page).toHaveURL(`${origin}/gallery`);
			} finally {
				claim.release();
				release.resolve();
			}
			await page.goBack();
			await expect(
				page.getByRole("heading", { name: `${studio === "image" ? "Image" : "Video"} Studio` }),
			).toBeVisible();
			expect.soft(page.url()).toBe(`${origin}/${studio}`);
			expect.soft(await draft(page).inputValue()).toBe(manual);
			await page.goForward();
			await expect(page).toHaveURL(`${origin}/gallery`);
			await page.goBack();
			await expect(draft(page)).toHaveValue(manual);
			saved = undefined;
			await page.reload();
			await expect(draft(page)).toHaveValue("");
			expect(claims).toEqual([id]);
			expect(checks).toHaveLength(1);
		});
	});
}

for (const leaveView of [false, true]) {
	test(`a full-prompt 404 fences held Jobs data ${leaveView ? "across Activity navigation" : "during Activity refresh"} before Privacy replies`, async ({
		page,
		context,
	}) => {
		await withStudio(page, async (origin) => {
			await page.clock.install();
			let recent: { job: string; phase: "failed"; name: string; time: number }[] = [];
			await page.route(`${origin}/activity`, (route) =>
				route.fulfill({ json: { items: [], recent, overflow: 0 } }),
			);
			const firstPoll = page.waitForResponse(`${origin}/activity`);
			// Replay the same route's held data when Activity opens the protected job detail.
			const path = leaveView ? "/jobs/size" : "/jobs";
			const data = `**${path}/__data.json*`;
			await page.goto(`${origin}${path}`);
			await firstPoll;
			const job = page.locator("#job-size");
			await expect(again(page, "size")).toBeVisible();
			const privacy = await context.newPage();
			await privacy.goto(`${origin}/settings/privacy`);
			await privacy.getByRole("switch", { name: "Save prompts" }).click();
			const deletion = await holdResponse(privacy, "**/settings/privacy?/prompts");
			const oldJobs = await holdResponse(page, data);
			const missing = await holdResponse(page, "**/jobs/size/prompt");
			const incoming = Promise.withResolvers<void>();
			const resume = Promise.withResolvers<void>();
			let fresh: Awaited<ReturnType<typeof holdResponse>> | undefined;
			try {
				const activity = page.getByRole("region", { name: "Activity" });
				recent = [{ job: "size", phase: "failed", name: "FLUX 3 Klein", time: Date.now() }];
				await page.clock.fastForward(16_000);
				const old = await oldJobs.ready;
				expect(await old.text()).toContain(marker);
				await privacy.getByRole("button", { name: "Turn off and delete" }).click();
				expect((await deletion.ready).status()).toBe(200);
				const processed = await page.evaluateHandle(() => {
					const actual = window.fetch;
					const done = Promise.withResolvers<void>();
					window.fetch = Object.assign(
						(...args: Parameters<typeof fetch>) => {
							const pending = actual(...args);
							if (args[0] === "/jobs/size/prompt") {
								window.fetch = actual;
								// The disclosure's await resumes before this queued callback.
								void pending.then(() => queueMicrotask(done.resolve));
							}
							return pending;
						},
						{ preconnect: actual.preconnect },
					);
					return { finished: done.promise };
				});
				await job.getByText("Show full prompt", { exact: true }).click();
				expect((await missing.ready).status()).toBe(404);

				// Sample a pending entrance into Jobs from the same pre-deletion reply.
				if (leaveView) {
					await page.getByRole("link", { name: "Gallery", exact: true }).click();
					await expect(page.getByRole("heading", { name: "Gallery", exact: true })).toBeVisible();
					await page.route(
						data,
						async (route) => {
							incoming.resolve();
							await resume.promise;
							await route.fulfill({ response: old });
						},
						{ times: 1 },
					);
					await activity.getByRole("link", { name: /Failed.*FLUX 3 Klein/ }).click();
					await incoming.promise;
				}

				fresh = await holdResponse(page, data);
				missing.release();
				await processed.evaluate(({ finished }) => finished);
				if (!leaveView) {
					await expect(job.locator("details")).toHaveCount(0);
					await expect(again(page, "size")).toHaveCount(0);
				}

				const repainted = await page.evaluateHandle((text) => {
					const observed: string[] = [];
					new MutationObserver(() => {
						const element = document.querySelector("#job-size");
						if (element?.textContent?.includes(text)) observed.push(text);
						if (element?.querySelector('a[href="/image?from=size"]')) observed.push("Run again");
					}).observe(document.body, { childList: true, subtree: true, characterData: true });
					return observed;
				}, marker);
				const missingLabel = job.getByText("Prompt not saved.", { exact: true });
				if (leaveView) {
					resume.resolve();
					await expect(page).toHaveURL(`${origin}${path}`);
				}
				// Deliberately deliver the old Activity response after the 404 and any navigation.
				oldJobs.release();
				await oldJobs.settled;
				await expect(job).toBeVisible();
				expect(await (await fresh.ready).text()).not.toContain(marker);
				await expect(again(page, "size")).toHaveCount(0);

				fresh.release();
				await expect(missingLabel).toBeVisible();
				expect(await repainted.jsonValue()).toEqual([]);
			} finally {
				oldJobs.release();
				missing.release();
				deletion.release();
				resume.resolve();
				fresh?.release();
				await privacy.close();
			}
		});
	});
}

test("a Run again link keeps its authentication redirect and drops data with no session", async ({
	page,
	browser,
}) => {
	await withStudio(page, async (origin) => {
		const anonymous = await browser.newContext();
		try {
			const guest = await anonymous.newPage();
			await guest.goto(`${origin}/image?from=size`);
			await expect(guest).toHaveURL(`${origin}/sign-in`);
			await expect(draft(guest)).toHaveCount(0);
		} finally {
			await anonymous.close();
		}
		await page.route(
			"**/image/__data.json?from=size*",
			async (route) => {
				const response = await route.fetch();
				const body = (await response.text()).replace(/,"sessionId":\d+/, "");
				await route.fulfill({ response, body });
			},
			{ times: 1 },
		);
		await page.goto(`${origin}/image?from=size`);
		await expect(page).toHaveURL(`${origin}/image`);
		await expect(page.getByText("Saved prompts are unavailable.", { exact: true })).toBeVisible();
		await expect(draft(page)).toHaveValue("");
	});
});

test("a delayed prefill cannot restore deleted history", async ({ page, context }) => {
	await withStudio(page, async (origin) => {
		const privacy = await context.newPage();
		await page.goto(`${origin}/jobs`);
		await privacy.goto(`${origin}/settings/privacy`);
		const held = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		await page.route("**/image/__data.json?from=size*", async (route) => {
			const response = await route.fetch();
			expect(await response.text()).toContain(marker);
			held.resolve();
			await release.promise;
			await route.fulfill({ response }).catch(() => {});
		});
		try {
			await again(page, "size").click({ noWaitAfter: true });
			await held.promise;
			await privacy.getByRole("switch", { name: "Save prompts" }).click();
			await privacy.getByRole("button", { name: "Turn off and delete" }).click();
			await expect(privacy.getByText("No saved prompts")).toBeVisible();
		} finally {
			release.resolve();
		}
		await expect(page.getByText(absent, { exact: true })).toBeVisible();
		await expect(draft(page)).toHaveValue("");
		await expect(page).toHaveURL(`${origin}/image`);
	});
});

async function withRestorableStudio(
	page: Page,
	run: (
		origin: string,
		restore: (keepPrompts?: boolean) => Promise<void>,
		password: string,
	) => Promise<void>,
) {
	const scratch = await createOwnerDirectory();
	const directory = join(scratch, "live");
	const backup = join(scratch, "backup");
	await mkdir(directory, { mode: 0o700 });
	const provider = startProviderFixtures();
	const writes: string[] = [];
	page.context().on("request", (request) => {
		if (request.method() === "POST" && !new URL(request.url()).pathname.startsWith("/owner/"))
			writes.push(request.url());
	});
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		studio = await startStudio(directory, "0", false, provider.env);
		const password = randomUUID();
		await claimOwner(page, studio, password);
		const { origin, port } = studio.origin;
		await studio.stop();
		await seed(directory, false);
		await cp(directory, backup, { recursive: true });
		studio = await startStudio(directory, port, false, provider.env);
		await page.goto(`${origin}/jobs`);
		const restore = async (keepPrompts = false) => {
			await studio?.stop();
			await rename(directory, join(scratch, randomUUID()));
			await cp(backup, directory, {
				recursive: true,
				filter: (source) => keepPrompts || source !== join(backup, "prompts"),
			});
			studio = await startStudio(directory, port, false, provider.env);
		};
		await run(origin, restore, password);
		for (const prompt of [marker, videoPrompt]) expect(studio.diagnostics()).not.toContain(prompt);
		expect(provider.requests.filter(({ method }) => method === "POST")).toEqual([]);
		expect(writes).toEqual([]);
	} finally {
		await studio?.stop();
		await provider.stop();
		await rm(scratch, { recursive: true, force: true });
	}
}

for (const [composer, id, prompt] of [
	["image", "size", marker],
	["video", "video", videoPrompt],
] as const) {
	test(`a delayed ${composer} prefill stays empty after restoring a backup without prompts`, async ({
		page,
		context,
	}) => {
		await withRestorableStudio(page, async (origin, restore) => {
			const link = again(page, id);
			// Jobs renders the link after the browser session resumes and its private data loads.
			await expect(link).toBeVisible();
			const before = await page.evaluate(
				async (path) => (await fetch(path)).json(),
				promptStatePath,
			);
			expect(before).toEqual({ enabled: true, revision: 0, startupId: expect.any(String) });
			const held = await holdResponse(page, `**/${composer}/__data.json?from=${id}*`);
			try {
				await link.click();
				const data = await (await held.ready).text();
				expect(data).toContain(prompt);
				expect(data).toContain(before.startupId);
				await restore();
				const fresh = await context.newPage();
				await fresh.goto(`${origin}/jobs`);
				await expect(fresh.locator(`#job-${id}`)).toContainText("Prompt not saved.");
				await expect(again(fresh, id)).toHaveCount(0);
				const checked = page.waitForResponse(
					(response) => new URL(response.url()).pathname === promptStatePath && response.ok(),
				);
				held.release();
				const restored = await (await checked).json();
				expect(restored).toMatchObject({ enabled: true, revision: 0 });
				await expect(page).toHaveURL(`${origin}/${composer}`);
				await expect(draft(page)).toHaveValue("");
				await expect(page.getByText(absent, { exact: true })).toBeVisible();
				expect(restored.startupId).toEqual(expect.any(String));
				expect(restored.startupId).not.toBe(before.startupId);
			} finally {
				held.release();
				await held.settled;
			}
		});
	});

	test(`a sampled ${composer} validation stays empty after another tab signs in to a restored listener`, async ({
		page,
		context,
	}) => {
		// The older tab can miss every live notice and still read the durable observation.
		await page.addInitScript(() => {
			Reflect.deleteProperty(globalThis, "BroadcastChannel");
			addEventListener("storage", (event) => event.stopImmediatePropagation());
		});
		await withRestorableStudio(page, async (origin, restore, password) => {
			const held = await holdResponse(page, `**${promptStatePath}`);
			const firstBearerRead = Promise.withResolvers<void>();
			const allowReads = Promise.withResolvers<void>();
			const finishOldTab = Promise.withResolvers<void>();
			let validations = 0;
			page.on("request", (request) => {
				if (new URL(request.url()).pathname === promptStatePath) validations++;
			});
			try {
				await again(page, id).click();
				const sampled = await (await held.ready).json();
				expect(sampled).toEqual({
					enabled: true,
					revision: 0,
					startupId: expect.any(String),
				});
				await expect(draft(page)).toHaveValue("");
				// The old tab can't observe the new listener while its validation is pending.
				await page.route(`${origin}/**`, async (route) => {
					await finishOldTab.promise;
					await route.abort();
				});
				await restore();
				const fresh = await context.newPage();
				await fresh.route(`${origin}/**`, async (route) => {
					const request = route.request();
					// Keep the sign-in form open even though this context has a stored key.
					if (new URL(request.url()).pathname === "/owner/resume") {
						await route.abort();
						return;
					}
					if (request.headers().authorization) {
						firstBearerRead.resolve();
						await allowReads.promise;
					}
					await route.continue();
				});
				await fresh.goto(`${origin}/sign-in`);
				await fresh.getByLabel("Username").fill("creator");
				await fresh.getByLabel("Password", { exact: true }).fill(password);
				const signed = fresh.waitForResponse(`${origin}/owner/sign-in`);
				await fresh.getByRole("button", { name: "Sign in", exact: true }).click();
				const issued = await signed;
				expect(issued.ok()).toBe(true);
				const startup = issued.headers()[startupHeader];
				expect(startup).toEqual(expect.any(String));
				expect(startup).not.toBe(sampled.startupId);
				// The application's first authenticated read is still at the browser boundary.
				await firstBearerRead.promise;
				const recorded = await fresh.evaluate(() => {
					const installation = document.querySelector<HTMLMetaElement>(
						'meta[name="siluet-installation"]',
					)?.content;
					return localStorage.getItem(`siluet-startup-${installation}`);
				});
				expect(recorded).toBe(startup);
				held.release();
				await expect(draft(page)).toHaveValue("");
				await expect(page.getByText(absent, { exact: true })).toBeVisible();
				expect(validations).toBe(1);
				allowReads.resolve();
				await expect(fresh).toHaveURL(`${origin}/`);
				await fresh.getByRole("link", { name: "Jobs", exact: true }).click();
				await expect(fresh.locator(`#job-${id}`)).toContainText("Prompt not saved.");
				await expect(again(fresh, id)).toHaveCount(0);
			} finally {
				held.release();
				await held.settled;
				allowReads.resolve();
				finishOldTab.resolve();
			}
		});
	});
}

test("a restore can only fence a prefill once observed, and an applied draft stays editable", async ({
	page,
	context,
}) => {
	await withRestorableStudio(page, async (origin, restore) => {
		const held = await holdResponse(page, `**${promptStatePath}`);
		const network = Promise.withResolvers<void>();
		try {
			await again(page, "size").click();
			expect((await held.ready).ok()).toBe(true);
			// Pause any other request, including the navigation that strips the prefill URL.
			await page.route(`${origin}/**`, async (route) => {
				await network.promise;
				await route.continue();
			});
			await restore();
			// No page has contacted the restored listener. The old validation can still commit.
			held.release();
			await expect(draft(page)).toHaveValue(marker);
			network.resolve();
			await expect(page).toHaveURL(`${origin}/image`);
			const fresh = await context.newPage();
			await fresh.goto(`${origin}/jobs`);
			await expect(fresh.locator("#job-size")).toContainText("Prompt not saved.");
			await expect(draft(page)).toHaveValue(marker);
			await draft(page).fill("An edited draft");
			await expect(draft(page)).toHaveValue("An edited draft");
		} finally {
			network.resolve();
			held.release();
			await held.settled;
		}
	});
});

test("validations from two earlier listeners cannot undo the latest observation", async ({
	page,
	context,
}) => {
	await withRestorableStudio(page, async (origin, restore) => {
		const first = await holdResponse(page, `**${promptStatePath}`);
		try {
			await again(page, "size").click();
			const firstState = await (await first.ready).json();
			await restore(true);
			const secondPage = await context.newPage();
			await secondPage.goto(`${origin}/jobs`);
			const second = await holdResponse(secondPage, `**${promptStatePath}`);
			try {
				await again(secondPage, "video").click();
				const secondState = await (await second.ready).json();
				expect(secondState.startupId).not.toBe(firstState.startupId);
				await restore();
				const latest = await context.newPage();
				await latest.goto(`${origin}/jobs`);
				await expect(latest.locator("#job-video")).toContainText("Prompt not saved.");
				second.release();
				await expect(secondPage.getByText(absent, { exact: true })).toBeVisible();
				await expect(draft(secondPage)).toHaveValue("");
				first.release();
				await expect(page.getByText(absent, { exact: true })).toBeVisible();
				await expect(draft(page)).toHaveValue("");
			} finally {
				second.release();
				await second.settled;
			}
		} finally {
			first.release();
			await first.settled;
		}
	});
});

test("a late resume from an unobserved listener cannot replace the latest startup", async ({
	page,
	context,
}) => {
	await withRestorableStudio(page, async (origin, restore) => {
		await expect(again(page, "size")).toBeVisible();
		await page.route(`${origin}/**`, (route) => route.abort());
		await restore();
		const delayed = await context.newPage();
		const resume = await holdResponse(delayed, "**/owner/resume");
		const sent = Promise.withResolvers<void>();
		// Once the held resume reaches the wrapper, pause its first use of that bearer so
		// another response cannot repair an incorrect startup before we read the marker.
		const unblock = Promise.withResolvers<void>();
		await delayed.route("**/jobs/__data.json*", async (route) => {
			sent.resolve();
			await unblock.promise;
			await route.abort();
		});
		try {
			await delayed.goto(`${origin}/jobs`);
			const reply = await resume.ready;
			const stopped = reply.headers()[startupHeader];
			expect(reply.ok()).toBe(true);
			expect(stopped).toEqual(expect.any(String));
			await restore(true);
			const latest = await context.newPage();
			await latest.goto(`${origin}/jobs`);
			await expect(again(latest, "size")).toBeVisible();
			resume.release();
			await sent.promise;
			const recorded = await latest.evaluate(() => {
				const installation = document.querySelector<HTMLMetaElement>(
					'meta[name="siluet-installation"]',
				)?.content;
				return localStorage.getItem(`siluet-startup-${installation}`);
			});
			expect(recorded).toEqual(expect.any(String));
			expect(recorded).not.toBe(stopped);
			await again(latest, "size").click();
			await expect(latest).toHaveURL(`${origin}/image`);
			await expect(draft(latest)).toHaveValue(marker);
		} finally {
			resume.release();
			await resume.settled;
			unblock.resolve();
			await delayed.close();
		}
	});
});

test("committed deletion blocks a held prefill before Privacy receives its response", async ({
	page,
	context,
}) => {
	await withStudio(page, async (origin) => {
		const privacy = await context.newPage();
		await page.goto(`${origin}/jobs`);
		await privacy.goto(`${origin}/settings/privacy`);
		const heldDraft = await holdResponse(page, "**/image/__data.json?from=size*");
		const deletion = await holdResponse(privacy, "**/settings/privacy?/prompts");
		try {
			await again(page, "size").click({ noWaitAfter: true });
			expect(await (await heldDraft.ready).text()).toContain(marker);
			await privacy.getByRole("switch", { name: "Save prompts" }).click();
			await privacy.getByRole("button", { name: "Turn off and delete" }).click();
			expect((await deletion.ready).status()).toBe(200);
			heldDraft.release();
			await expect(page).toHaveURL(`${origin}/image`);
			await expect(draft(page)).toHaveValue("");
			await expect(page.getByText(absent, { exact: true })).toBeVisible();
		} finally {
			heldDraft.release();
			deletion.release();
		}
		await expect(privacy.getByText("No saved prompts")).toBeVisible();
	});
});

for (const transport of ["storage", "broadcast"] as const) {
	test(`a ${transport} notice fences a held validation even when Privacy has no intent lock`, async ({
		page,
		context,
	}) => {
		await withStudio(page, async (origin) => {
			const privacy = await context.newPage();
			await privacy.addInitScript((transport) => {
				// A tab running the published preview posts notices but takes no deletion lock.
				Object.defineProperty(navigator, "locks", { value: undefined });
				if (transport === "storage") {
					Reflect.deleteProperty(globalThis, "BroadcastChannel");
				} else {
					const set = Storage.prototype.setItem;
					Storage.prototype.setItem = function (key, value) {
						if (key.startsWith("siluet-prompts-"))
							throw new DOMException("Test quota", "QuotaExceededError");
						set.call(this, key, value);
					};
				}
			}, transport);
			await privacy.goto(`${origin}/settings/privacy`);
			await page.goto(`${origin}/jobs`);
			const validation = await holdResponse(page, `**${promptStatePath}`);
			try {
				await again(page, "video").click();
				expect(await (await validation.ready).json()).toMatchObject({ enabled: true, revision: 0 });
				await expect(draft(page)).toHaveValue("");
				await page.evaluate((transport) => {
					const installation = document.querySelector<HTMLMetaElement>(
						'meta[name="siluet-installation"]',
					)?.content;
					const key = `siluet-prompts-${installation}`;
					const received = () => document.documentElement.setAttribute("data-notice-received", "");
					if (transport === "storage") {
						window.addEventListener("storage", (event) => {
							if (event.key === key) received();
						});
					} else {
						const channel = new BroadcastChannel(key);
						channel.onmessage = ({ data }) => {
							if (data.revision !== 1) return;
							received();
							channel.close();
						};
					}
				}, transport);
				await privacy.getByRole("switch", { name: "Save prompts" }).click();
				await privacy.getByRole("button", { name: "Turn off and delete" }).click();
				await expect(privacy.getByText("No saved prompts")).toBeVisible();
				await expect(page.locator("html")).toHaveAttribute("data-notice-received", "");
			} finally {
				validation.release();
			}
			await expect(page).toHaveURL(`${origin}/video`);
			await expect(page.getByText(absent, { exact: true })).toBeVisible();
			await expect(draft(page)).toHaveValue("");
		});
	});
}

test("a revision check cannot replace a navigation already in progress", async ({ page }) => {
	await withStudio(page, async (origin) => {
		await page.goto(`${origin}/jobs`);
		const validation = await holdResponse(page, `**${promptStatePath}`);
		const video = await holdResponse(page, "**/video/__data.json*");
		const replacements: string[] = [];
		page.on("request", (request) => {
			const url = new URL(request.url());
			if (url.pathname === "/image/__data.json" && !url.searchParams.has("from"))
				replacements.push(request.url());
		});

		try {
			await again(page, "size").click();
			expect((await validation.ready).ok()).toBe(true);
			await expect(draft(page)).toHaveValue("");
			await page.getByRole("link", { name: "Video Studio", exact: true }).click();
			expect((await video.ready).ok()).toBe(true);
			validation.release();
			await validation.settled;
		} finally {
			validation.release();
			video.release();
		}
		await expect(page).toHaveURL(`${origin}/video`);
		await expect(draft(page)).toHaveValue("");
		expect(replacements).toEqual([]);
	});
});

test("signing out while a revision check is held drops the pending prefill", async ({
	page,
	context,
}) => {
	await withStudio(page, async (origin) => {
		const other = await context.newPage();
		await page.goto(`${origin}/jobs`);
		await other.goto(origin);
		const validation = await holdResponse(page, `**${promptStatePath}`);
		try {
			await again(page, "size").click();
			expect((await validation.ready).ok()).toBe(true);
			await other.getByRole("button", { name: "Sign out" }).click();
			await expect(page).toHaveURL(`${origin}/sign-in`);
			await expect(draft(page)).toHaveCount(0);
		} finally {
			validation.release();
		}
		await validation.settled;
		await expect(page).toHaveURL(`${origin}/sign-in`);
		await expect(draft(page)).toHaveCount(0);
	});
});

for (const [composer, id, prompt] of [
	["image", "size", marker],
	["video", "video", videoPrompt],
] as const) {
	for (const transport of ["delivered", "missed"] as const) {
		test(`a sampled ${composer} prefill drops after a ${transport} sign-out notice`, async ({
			page,
			context,
		}) => {
			await page.addInitScript((missed) => {
				// Only the notice, when delivered, can start a check in this tab.
				addEventListener("focus", (event) => event.stopImmediatePropagation());
				document.addEventListener("visibilitychange", (event) => event.stopImmediatePropagation());
				if (missed) {
					Reflect.deleteProperty(globalThis, "BroadcastChannel");
					addEventListener("storage", (event) => event.stopImmediatePropagation());
				}
			}, transport === "missed");
			await withStudio(page, async (origin, _directory, _stop, password) => {
				const other = await context.newPage();
				if (transport === "delivered") {
					await other.addInitScript(() => {
						const set = Storage.prototype.setItem;
						Storage.prototype.setItem = function (key, value) {
							if (!key.startsWith("siluet-owner-")) set.call(this, key, value);
						};
					});
				}
				await other.goto(origin);
				await page.goto(`${origin}/jobs`);
				const notice = () =>
					page.evaluate(() => {
						const installation = document.querySelector<HTMLMetaElement>(
							'meta[name="siluet-installation"]',
						)?.content;
						const stored = localStorage.getItem(`siluet-owner-${installation}`);
						return stored && JSON.parse(stored);
					});
				const prior = await notice();
				const held = await holdResponse(page, `**${promptStatePath}`);
				const checking = Promise.withResolvers<void>();
				const release = Promise.withResolvers<void>();
				const urls: URL[] = [];
				const writes: string[] = [];
				page.on("request", (request) => {
					const url = new URL(request.url());
					urls.push(url);
					if (
						request.method() === "POST" &&
						(reviewPath.test(url.pathname) ||
							queuePath.test(url.pathname) ||
							url.pathname.startsWith(`/${composer}/files/`))
					)
						writes.push(url.pathname);
				});
				try {
					await again(page, id).click();
					const sampled = await held.ready;
					expect(sampled.ok()).toBe(true);
					await expect(draft(page)).toHaveValue("");
					await page.route(
						(url) => url.pathname === "/owner/session" || url.pathname === "/owner/resume",
						async (route) => {
							checking.resolve();
							await release.promise;
							await route.continue();
						},
					);
					await other.getByRole("button", { name: "Sign out" }).click();
					await expect(other).toHaveURL(`${origin}/sign-in`);
					const signedOut = await notice();
					if (transport === "delivered") {
						expect(signedOut).toEqual(prior);
						await checking.promise;
					} else {
						expect(signedOut).not.toEqual(prior);
						expect(signedOut).toMatchObject({ kind: "sign-out", sessionId: null });
					}
					if (composer === "video") {
						await other.getByLabel("Username").fill("creator");
						await other.getByLabel("Password", { exact: true }).fill(password);
						const signingIn = other.waitForResponse(`${origin}/owner/sign-in`);
						await other.getByRole("button", { name: "Sign in", exact: true }).click();
						const signed = await signingIn;
						expect(signed.ok()).toBe(true);
						expect(signed.headers()[startupHeader]).toBe(sampled.headers()[startupHeader]);
						await expect(other).toHaveURL(`${origin}/`);
						if (transport === "delivered") expect(await notice()).toEqual(prior);
						else
							expect(await notice()).toMatchObject({
								kind: "sign-in",
								sessionId: expect.any(String),
							});
					}
					held.release();
					// Observe the settled validation while the owner session check is still held.
					await expect(
						page.getByText("Saved prompts are unavailable.", { exact: true }),
					).toBeVisible();
					await expect(page).toHaveURL(`${origin}/${composer}`);
					expect(await draft(page).inputValue()).toBe("");
					expect(writes).toEqual([]);
					const requested = urls.map((url) => decodeURIComponent(url.href)).join("\n");
					expect(requested).not.toContain(prompt);
					expect(requested).not.toContain(secret);
					expect(urls.filter(({ pathname }) => pathname === promptStatePath)).toHaveLength(1);
				} finally {
					release.resolve();
					held.release();
					await held.settled;
				}
			});
		});
	}

	test(`${composer} prefill survives bearer renewal for the same session`, async ({ page }) => {
		await withStudio(page, async (origin) => {
			await page.goto(`${origin}/jobs`);
			await page.route(
				`**${promptStatePath}`,
				async (route) => {
					const response = await route.fetch({
						headers: { ...route.request().headers(), authorization: "Bearer retired-fixture" },
					});
					await route.fulfill({ response });
				},
				{ times: 1 },
			);
			const renewed = page.waitForResponse(`${origin}/owner/resume`);
			const refused = page.waitForResponse(
				(response) =>
					new URL(response.url()).pathname === promptStatePath && response.status() === 401,
			);
			await again(page, id).click();
			expect((await refused).headers()["www-authenticate"]).toBe('Bearer error="invalid_token"');
			expect((await renewed).ok()).toBe(true);
			await expect(page).toHaveURL(`${origin}/${composer}`);
			await expect(draft(page)).toHaveValue(prompt);
		});
	});
}

test("Run again never stages files remembered by Image Studio", async ({ page }) => {
	await withStudio(page, async (origin) => {
		await page.goto(`${origin}/image`);
		await page.getByLabel("Operation", { exact: true }).selectOption("edit");
		const isStage = (request: { url(): string; method(): string }) =>
			new URL(request.url()).pathname.startsWith("/image/files/") && request.method() === "POST";
		const staged = page.waitForResponse((response) => isStage(response.request()));
		await page.getByLabel("Reference image 1", { exact: true }).setInputFiles({
			name: "remembered.png",
			mimeType: "image/png",
			buffer: referencePng,
		});
		expect((await staged).ok()).toBe(true);
		await page.getByRole("link", { name: "Jobs", exact: true }).click();
		const posts: string[] = [];
		page.on("request", (request) => {
			if (isStage(request)) posts.push(request.url());
		});

		await again(page, "bria").click();
		await expect(page).toHaveURL(`${origin}/image`);
		await expect(page.getByText(attach, { exact: true })).toBeVisible();
		await expect(page.getByRole("img", { name: "Reference image 1", exact: true })).toHaveCount(0);
		expect(posts).toEqual([]);
	});
});

test("an unavailable store offers no Run again and fills no draft", async ({ page }) => {
	await withStudio(
		page,
		async (origin) => {
			await page.goto(`${origin}/jobs`);
			await expect(page.locator("#job-size")).toContainText("Saved prompts are unavailable.");
			await expect(page.getByRole("link", { name: "Run again" })).toHaveCount(0);
			await page.goto(`${origin}/image?from=size`);
			await expect(page.getByText("Saved prompts are unavailable.", { exact: true })).toBeVisible();
			await expect(draft(page)).toHaveValue("");
		},
		{ unavailable: true },
	);
});

for (const [studio, id, action] of [
	["video", "video", "prompts"],
	["image", "size", "offer"],
] as const) {
	test(`a sampled ${studio} validation cannot restore history during ${action} deletion`, async ({
		page,
		context,
	}) => {
		await withStudio(page, async (origin) => {
			const privacy = await context.newPage();
			await page.goto(`${origin}/jobs`);
			await privacy.goto(`${origin}/settings/privacy${action === "offer" ? "?offer" : ""}`);
			const validation = await holdResponse(page, `**${promptStatePath}`);
			const deletion = await holdResponse(privacy, `**/settings/privacy?/${action}`);
			try {
				await again(page, id).click();
				const sampled = await (await validation.ready).json();
				expect(sampled).toMatchObject({ enabled: true, revision: 0 });
				await expect(draft(page)).toHaveValue("");
				await privacy.getByRole("switch", { name: "Save prompts" }).click();
				if (action === "offer")
					await privacy.getByRole("button", { name: "Continue to studio" }).click();
				await privacy.getByRole("button", { name: "Turn off and delete" }).click();
				expect((await deletion.ready).status()).toBe(200);
				const committed = await privacy.evaluate(
					async (path) => (await fetch(path)).json(),
					promptStatePath,
				);
				expect(committed).toEqual({ enabled: false, revision: 1, startupId: sampled.startupId });
				validation.release();
				await expect(page).toHaveURL(`${origin}/${studio}`);
				await expect(draft(page)).toHaveValue("");
				await expect(page.getByText(absent, { exact: true })).toBeVisible();
			} finally {
				validation.release();
				deletion.release();
			}
			await deletion.settled;
			if (action === "offer") await expect(privacy).toHaveURL(`${origin}/`);
			else await expect(privacy.getByText("No saved prompts")).toBeVisible();
			await expect(draft(page)).toHaveValue("");
		});
	});

	test(`a pending ${studio} prefill leaves a manual draft and its fresh Review intact`, async ({
		page,
	}) => {
		const work = "Work entered while the history lookup waits";
		await withStudio(page, async (origin) => {
			await page.goto(`${origin}/jobs`);
			const validation = await holdResponse(page, `**${promptStatePath}`);
			try {
				await again(page, id).click();
				expect((await validation.ready).ok()).toBe(true);
				await draft(page).fill(work);
				await expect(draft(page)).toBeFocused();
				await expect(page).toHaveURL(`${origin}/${studio}`);
				const reviewing = reviewed(page);
				await page.getByRole("button", { name: "Review request", exact: true }).click();
				const review = await reviewing;
				expect(review.ok()).toBe(true);
				expect(review.request().postDataJSON()).toMatchObject({ draft: { prompt: work } });
			} finally {
				validation.release();
			}
			await validation.settled;
			await expect(page).toHaveURL(`${origin}/${studio}`);
			await expect(draft(page)).toHaveValue(work);
			await expect(page.getByRole("button", { name: "Queue 1 request" })).toBeVisible();
		});
	});
}

test("a restored backup can prefill despite older browser notices", async ({ page }) => {
	await withStudio(page, async (origin) => {
		await page.goto(origin);
		await page.evaluate(() => {
			const installation = document.querySelector<HTMLMetaElement>(
				'meta[name="siluet-installation"]',
			)?.content;
			if (!installation) throw new Error("Missing installation");
			const key = `siluet-prompts-${installation}`;
			localStorage.setItem(key, JSON.stringify({ id: "before-backup-restore", revision: 42 }));
			localStorage.setItem(`siluet-prompt-deletion-${installation}`, "before-backup-restore");
		});
		await page.goto(`${origin}/image?from=size`);
		await expect(page).toHaveURL(`${origin}/image`);
		await expect(draft(page)).toHaveValue(marker);
		await expect(page.getByLabel("Custom size (WIDTHxHEIGHT)")).toHaveValue("2048x1536");
	});
});

test("canceling a confirmation leaves the pending prefill and an ordinary draft alone", async ({
	page,
	context,
}) => {
	await withStudio(page, async (origin) => {
		const privacy = await context.newPage();
		const ordinary = await context.newPage();
		await ordinary.goto(`${origin}/video`);
		await draft(ordinary).fill("An ordinary draft in another tab");
		await page.goto(`${origin}/jobs`);
		await privacy.goto(`${origin}/settings/privacy`);
		const validation = await holdResponse(page, `**${promptStatePath}`);
		const toggle = privacy.getByRole("switch", { name: "Save prompts" });
		try {
			await again(page, "size").click();
			expect((await validation.ready).ok()).toBe(true);
			await toggle.click();
			await privacy.getByRole("button", { name: "Cancel", exact: true }).click();
			await expect(toggle).toBeChecked();
		} finally {
			validation.release();
		}
		await expect(page).toHaveURL(`${origin}/image`);
		await expect(draft(page)).toHaveValue(marker);
		await toggle.click();
		await privacy.getByRole("button", { name: "Turn off and delete" }).click();
		await expect(privacy.getByText("No saved prompts")).toBeVisible();
		await expect(draft(page)).toHaveValue(marker);
		await expect(draft(ordinary)).toHaveValue("An ordinary draft in another tab");
	});
});

test("failed overlapping confirmations release only their own prefill fences", async ({
	page,
	context,
}) => {
	await withStudio(page, async (origin) => {
		const privacy = await context.newPage();
		const other = await context.newPage();
		await privacy.goto(`${origin}/settings/privacy`);
		await other.goto(`${origin}/settings/privacy`);
		const started = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		await privacy.route("**/settings/privacy?/prompts", async (route) => {
			started.resolve();
			await release.promise;
			await route.abort();
		});
		await other.route("**/settings/privacy?/prompts", (route) => route.abort());
		const confirmOff = async (tab: Page) => {
			await tab.getByRole("switch", { name: "Save prompts" }).click();
			await tab.getByRole("button", { name: "Turn off and delete" }).click();
		};
		const failed = (tab: Page) =>
			tab.getByText("Siluet could not save this setting. Try again.", { exact: true });
		try {
			await confirmOff(privacy);
			await started.promise;
			await confirmOff(other);
			await expect(failed(other)).toBeVisible();
			// The first POST is still unanswered. The live setting alone would let this draft in.
			await page.goto(`${origin}/image?from=size`);
			await expect(page).toHaveURL(`${origin}/image`);
			await expect(page.getByText("Saved prompts are unavailable.", { exact: true })).toBeVisible();
			await expect(draft(page)).toHaveValue("");
		} finally {
			release.resolve();
		}
		await expect(failed(privacy)).toBeVisible();
		// Neither POST committed. Fresh server reads can restore history after both fences settle.
		await page.goto(`${origin}/image?from=size`);
		await expect(page).toHaveURL(`${origin}/image`);
		await expect(draft(page)).toHaveValue(marker);
	});
});
