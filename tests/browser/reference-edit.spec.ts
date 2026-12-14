import { type APIResponse, expect, type Page } from "@playwright/test";
import poyoBundle from "../../pricing/v1/poyo.json";
import toapisBundle from "../../pricing/v1/toapis.json";
import { pricingCachePath } from "../../src/lib/server/services/pricing/local-feed";
import { createSeedreamDraft } from "../../src/lib/shared/image-studio/seedream";
import type { SeedreamProvider } from "../../src/lib/shared/image-studio/seedream-options";
import { decodePoyoPricingFeed, poyoFeedExpiryMs } from "../../src/lib/shared/pricing/poyo-feed";
import {
	decodeToapisPricingFeed,
	toapisFeedExpiryMs,
} from "../../src/lib/shared/pricing/toapis-feed";
import { seedLegacyToapisReviews } from "../fixtures/legacy-reference-review";
import {
	editedImagePath,
	editedPng,
	referenceHost,
	secondSignedReference,
	signedReference,
	tenSignedReferences,
} from "../fixtures/reference-edit";
import {
	bundledCurrent,
	changedReference,
	privateNames,
	prompt,
	providerPayload,
	withEditStudio,
} from "./edit-studio-fixture";
import { ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

const bundledPoyo = decodePoyoPricingFeed(poyoBundle);
if (!bundledPoyo) throw new Error("Invalid bundled Poyo.ai rates");
const bundledToapis = decodeToapisPricingFeed(toapisBundle);
if (!bundledToapis) throw new Error("Invalid bundled ToAPIs rates");
const bundledExpiry = {
	poyo: poyoFeedExpiryMs(bundledPoyo),
	toapis: toapisFeedExpiryMs(bundledToapis),
};

function edit(provider: SeedreamProvider, urls: readonly string[] = [signedReference]) {
	return {
		draft: {
			...createSeedreamDraft(provider, "edit"),
			prompt,
			references: urls.map((url) => ({ kind: "url", url: `  ${url}  ` })),
		},
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	};
}

function editOperationKey(provider: SeedreamProvider) {
	return {
		provider,
		model: provider === "poyo" ? "seedream-5.5" : "doubao-seedream-5-5",
		route: provider === "poyo" ? "POST /api/generate/submit" : "POST /v1/images/generations",
		operation: "reference-image-edit",
	};
}

async function readReview(response: APIResponse) {
	expect(response.status()).toBe(200);
	const review = (await response.json()) as {
		token: string;
		requiresConsent: boolean;
		quote: unknown;
	};
	expect(review).toMatchObject({
		token: expect.any(String),
		requiresConsent: expect.any(Boolean),
	});
	return review;
}

async function chooseReference(page: Page, slot: number, url: string) {
	await page
		.getByText("Use a URL", { exact: true })
		.nth(slot - 1)
		.press("Enter");
	const field = page.getByRole("textbox", {
		name: `HTTP or HTTPS URL for reference image ${slot}`,
	});
	await field.fill(`  ${url}  `);
	const name = privateNames[slot - 1];
	if (name) {
		await page
			.getByRole("textbox", {
				name: `Private name for reference ${slot === 1 ? "A" : "B"}`,
			})
			.fill(name);
	}
	await field.press("Enter");
}

for (const provider of ["poyo", "toapis"] as const) {
	test(`${provider} validates direct edit limits and authorizes the exact ordered payload`, async ({
		page,
	}) => {
		await withEditStudio(
			page,
			provider,
			"completed",
			async ({ origin, rates, fixtures, post, assertPrivate }) => {
				const before = fixtures.requests.length;
				const pair = [secondSignedReference, signedReference];
				const selections = [[signedReference], pair, tenSignedReferences];
				const quotes = ["8.6", "10.2", "23"];
				// ToAPIs adds $0.0064 (1.28 credits) per reference to the 3K tier.
				const toapisQuotes = [
					["13.92", "0.0696"],
					["15.2", "0.076"],
					["25.44", "0.1272"],
				];
				const clicks = await Promise.all(
					selections.map(async (urls, index) => {
						const input = edit(provider, urls);
						const review = await readReview(await post("/image/review", input));
						const [toapisCredits, toapisUsd] = toapisQuotes[index];
						const perRequest = provider === "poyo" ? quotes[index] : toapisCredits;
						expect(review).toMatchObject({
							requiresConsent: provider === "toapis",
							quote: {
								status: "known",
								sourceDate: rates.observedAt,
								perRequest,
								batch: perRequest,
								maxAttempts: 1,
								...(provider === "toapis" && {
									usd: { perRequest: toapisUsd, batch: toapisUsd },
									referenceImages: {
										count: urls.length,
										usdEach: "0.0064",
										approximateCreditsEach: "1.28",
									},
								}),
							},
						});
						return { ...input, token: review.token, acceptUnknown: review.requiresConsent };
					}),
				);
				const [single, two, ten] = clicks;
				const file = { kind: "file", file: { name: "fixture-local-only.png" } };
				const invalid = [
					{ ...single, draft: edit(provider, []).draft },
					{ ...ten, draft: edit(provider, [...tenSignedReferences, changedReference]).draft },
					{ ...single, draft: edit(provider, [signedReference, ` ${signedReference}\t`]).draft },
					{ ...single, draft: edit(provider, [signedReference, "not a URL"]).draft },
					{ ...single, draft: { ...single.draft, references: [file] } },
					{ ...single, draft: { ...single.draft, references: [...single.draft.references, file] } },
					{ ...two, count: 6 },
					{ ...two, retryLimit: 4 },
				];
				for (const route of ["/image/review", "/image/queue"]) {
					for (const input of invalid) {
						const response = await post(route, input);
						expect(response.status()).toBe(400);
						expect(await response.json()).toEqual({ error: "invalid" });
					}
				}
				for (const changed of [
					[signedReference, secondSignedReference],
					[secondSignedReference, changedReference],
				]) {
					const response = await post("/image/queue", {
						...two,
						draft: edit(provider, changed).draft,
					});
					expect(response.status()).toBe(400);
				}
				await page.goto(`${origin}/jobs`);
				await expect(page.getByRole("heading", { name: "No jobs yet" })).toBeVisible();
				expect(fixtures.requests.slice(before)).toEqual([]);

				const jobIds = new Set<string>();
				for (const click of clicks) {
					const queued = await post("/image/queue", click);
					expect(queued.status()).toBe(200);
					const result = (await queued.json()) as { jobId: string };
					expect(result.jobId).toEqual(expect.any(String));
					jobIds.add(result.jobId);
				}
				expect(jobIds.size).toBe(clicks.length);
				expect(fixtures.submissions).toEqual(
					selections.map((urls) => providerPayload(provider, urls)),
				);
				await page.reload();
				await expect(page.getByRole("article")).toHaveCount(clicks.length);
				await assertPrivate();
			},
			Date.parse(bundledCurrent[provider]),
		);
	});

	test(`${provider} requires fresh consent when bundled edit rates have expired`, async ({
		page,
	}) => {
		await withEditStudio(
			page,
			provider,
			"completed",
			async ({ origin, fixtures, post }) => {
				const before = fixtures.requests.length;
				const input = edit(provider, [signedReference, secondSignedReference]);
				const review = await readReview(await post("/image/review", input));
				expect(review).toMatchObject({
					requiresConsent: true,
					quote: { status: "unknown", reason: "expired-feed" },
				});
				const click = { ...input, token: review.token };
				expect((await post("/image/queue", click)).status()).toBe(400);
				await page.goto(`${origin}/jobs`);
				await expect(page.getByRole("heading", { name: "No jobs yet" })).toBeVisible();
				expect(fixtures.requests.slice(before)).toEqual([]);
				expect((await post("/image/queue", { ...click, acceptUnknown: true })).status()).toBe(200);
				expect(fixtures.submissions).toEqual([
					providerPayload(provider, [signedReference, secondSignedReference]),
				]);
			},
			bundledExpiry[provider],
		);
	});

	test(`${provider} reviews reordered slots, queues once and saves distinct output for offline reopening`, async ({
		page,
	}) => {
		test.setTimeout(75_000);
		await withEditStudio(
			page,
			provider,
			"link-missing-once",
			async ({
				origin,
				rates,
				fixtures,
				restart,
				assertPrivate,
				assertRedacted,
				assertOneSubmission,
			}) => {
				const beforeReview = fixtures.requests.length;
				const reviewPosts: unknown[] = [];
				const queuePosts: unknown[] = [];
				page.on("request", (request) => {
					if (request.method() !== "POST") return;
					if (request.url() === `${origin}/image/review`) reviewPosts.push(request.postDataJSON());
					if (request.url() === `${origin}/image/queue`) queuePosts.push(request.postDataJSON());
				});
				await page.clock.setFixedTime(new Date(rates.observedMs + 60_000));
				await page.setViewportSize({ width: 320, height: 760 });
				await page.goto(`${origin}/image`);
				await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
				await page.getByLabel("Operation", { exact: true }).selectOption("edit");
				await chooseReference(page, 1, signedReference);
				await chooseReference(page, 2, secondSignedReference);
				const review = page.getByRole("region", { name: "Review request", exact: true });
				const facts = review.getByRole("tabpanel", { name: "Review", exact: true });
				const inspect = review.getByRole("button", { name: "Review request", exact: true });
				const queue = review.getByRole("button", { name: "Queue 1 request", exact: true });
				const consent = review.getByRole("checkbox", { name: /unknown/i });
				const inspectDraft = async () => {
					const [response] = await Promise.all([
						page.waitForResponse(`${origin}/image/review`),
						inspect.press("Enter"),
					]);
					expect(response.status()).toBe(200);
					assertRedacted(await response.text());
					await expect(inspect).toHaveCount(0);
					return response.json();
				};
				await inspectDraft();
				if (provider === "toapis") {
					await expect(consent).toHaveAccessibleName(/fallback/i);
					await expect(queue).toBeDisabled();
					await consent.press("Space");
					await expect(consent).toBeChecked();
				}
				const request = page.getByRole("region", { name: "Request", exact: true });
				for (const area of [request, facts]) {
					if (provider === "poyo") {
						await expect(area).toContainText(/“image 1” and “image 2”/);
						await expect(area).toContainText(/Poyo.ai determines framing/);
					} else {
						await expect(area).toContainText(/Numbered prompt references are unspecified/);
					}
				}
				await request.getByRole("button", { name: "Move up reference image 2" }).press("Enter");
				await expect(
					request.getByRole("button", { name: "Move down reference image 1" }),
				).toBeFocused();
				await expect(
					request.getByRole("status").filter({ hasText: "Reference B moved to position 1 of 2." }),
				).toBeVisible();
				await expect(inspect).toBeEnabled();
				await expect(queue).toBeDisabled();
				await chooseReference(page, 3, tenSignedReferences[2]);
				await page.getByRole("button", { name: "Remove reference image 3" }).press("Enter");
				const menu = page.getByRole("button", { name: "Menu", exact: true });
				const navigation = page.getByRole("dialog");
				const openMenu = async () => {
					await menu.press("Enter");
					await expect(navigation.getByRole("button", { name: "Close menu" })).toBeFocused();
				};
				await openMenu();
				await navigation.getByRole("link", { name: "Settings", exact: true }).press("Enter");
				await expect(navigation).toHaveCount(0);
				await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
				await openMenu();
				await navigation.getByRole("link", { name: "Image Studio", exact: true }).press("Enter");
				await expect(page).toHaveURL(`${origin}/image`);
				for (const [index, label] of ["A", "B"].entries()) {
					await expect(
						page.getByRole("textbox", { name: `Private name for reference ${label}`, exact: true }),
					).toHaveValue(privateNames[index]);
				}
				await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
					prompt,
				);
				const { token, batch } = await inspectDraft();
				if (provider === "toapis") {
					await expect(consent).not.toBeChecked();
					await expect(queue).toBeDisabled();
					await consent.press("Space");
				}
				await expect(
					facts.getByRole("list").filter({ hasText: referenceHost }).getByRole("listitem"),
				).toHaveText([
					`1. Reference B · ${referenceHost} (URL reference)`,
					`2. Reference A · ${referenceHost} (URL reference)`,
				]);
				for (const name of privateNames) await expect(facts).not.toContainText(name);
				const disclosure = facts.getByRole("list", { name: "Provider disclosure" });
				await expect(disclosure).toContainText(
					/reachable.*during processing without cookies or extra headers/i,
				);
				await expect(disclosure).not.toContainText(/retention|upstream|signed link/i);
				await expect(facts.locator("[data-studio-price]")).toContainText(
					provider === "poyo" ? "10.2 Poyo.ai credits" : "15.2 ToAPIs credits",
				);
				if (provider === "toapis") {
					const price = facts.locator("[data-studio-price]");
					await expect(price).toContainText("$0.076 USD");
					await expect(price).toContainText(
						"Includes 2 reference images at $0.0064 (≈1.28 credits) each.",
					);
				}
				await expect(facts.locator("[data-studio-price]")).toContainText(
					rates.observedAt.slice(0, 10),
				);

				await review.getByRole("tab", { name: "Outgoing request" }).press("Enter");
				const outgoing = review.getByRole("tabpanel", { name: "Outgoing request" });
				expect(JSON.parse((await outgoing.locator("pre code").textContent()) ?? "")).toEqual(
					providerPayload(
						provider,
						["[remote URL hidden]", "[remote URL hidden]"],
						prompt.replace(/<.*>/, "<[URL hidden]>"),
					),
				);
				await assertPrivate(false);
				expect(fixtures.requests.slice(beforeReview)).toEqual([]);

				await review.getByRole("tab", { name: "Review", exact: true }).press("Enter");
				expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
					320,
				);
				const [queued] = await Promise.all([
					page.waitForResponse(`${origin}/image/queue`),
					queue.press("Enter"),
				]);
				expect(queued.status()).toBe(200);
				assertRedacted(await queued.text());
				const original = [signedReference, secondSignedReference];
				const reordered = [secondSignedReference, signedReference];
				const browserDraft = (urls: string[]) => ({
					...edit(provider, urls),
					operationKey: editOperationKey(provider),
					draft: {
						...createSeedreamDraft(provider, "edit"),
						prompt,
						references: urls.map((url) => ({ kind: "url", url, hostname: referenceHost })),
					},
				});
				const editor = {
					composer: expect.any(String),
					revision: expect.any(Number),
					attachments: [],
				};
				expect(reviewPosts).toEqual([
					{ ...browserDraft(original), batch: editor },
					{ ...browserDraft(reordered), batch: editor },
				]);
				expect(batch.terms).toEqual({
					batch: expect.any(String),
					revision: expect.any(Number),
					slots: [],
					requiresUploadConsent: false,
				});
				expect(queuePosts).toEqual([
					{
						...browserDraft(reordered),
						token,
						acceptUnknown: provider === "toapis",
						batch: {
							...editor,
							revision: batch.terms.revision,
							terms: batch.terms,
							acceptUploadCost: false,
						},
					},
				]);
				const { jobId } = await queued.json();
				expect(jobId).toEqual(expect.any(String));
				await viewQueuedJob(page, jobId);
				const job = page.getByRole("article");
				await expect(job).toHaveCount(1);
				await expect(job.getByText("Completed", { exact: true })).toBeVisible({ timeout: 20_000 });
				expect(fixtures.submissions).toEqual([providerPayload(provider, reordered)]);
				assertOneSubmission();
				await assertPrivate();
				expect(fixtures.requests.filter(({ path }) => path === editedImagePath)).toEqual([]);
				// The completing read had no usable link, so Jobs offers Retry download at once.
				const library = job.locator("[data-library]");
				await expect(library).toHaveText("Download failed", { timeout: 20_000 });
				await expect(job.getByRole("button", { name: "Save to Gallery" })).toHaveCount(0);
				const retry = job.getByRole("button", { name: "Retry download" });
				const open = job.getByRole("link", { name: "Open saved image" });
				await expect(job.getByText("Completed", { exact: true })).toBeVisible();
				await expect(open).toHaveCount(0);
				await assertPrivate();
				const [requested] = await Promise.all([
					page.waitForResponse(`${origin}/jobs/${jobId}?/download`),
					retry.press("Enter"),
				]);
				assertRedacted(await requested.text());
				await expect(retry).toHaveCount(0);
				await expect(library).toBeFocused();
				await expect(open).toBeVisible({ timeout: 20_000 });
				await expect(library).toHaveText("Saved");
				const path = await open.getAttribute("href");
				if (!path) throw new Error("Missing Gallery link.");
				const downloads = 1;
				expect(fixtures.requests.filter(({ path }) => path === editedImagePath)).toEqual(
					Array.from({ length: downloads }, () => ({
						path: editedImagePath,
						method: "GET",
						key: null,
					})),
				);
				const statusRequests = fixtures.requests.filter(({ path }) => path.includes("/status/"));
				expect(statusRequests.map(({ path }) => path)).toEqual(
					Array.from({ length: 2 }, () => fixtures.statusPaths[0]),
				);
				await assertPrivate();
				assertOneSubmission();

				await restart();
				const before = fixtures.requests.length;
				const removed = await ownerRequest(page).post(
					`${origin}/settings/providers/${provider}?/remove`,
					{
						headers: { origin, accept: "text/html" },
						form: { provider, jobWarning: "seen" },
					},
				);
				expect(removed.ok()).toBe(true);
				await page.goto(`${origin}/settings/providers/${provider}`);
				await expect(
					page
						.getByRole("region", { name: "Connection" })
						.getByText("Disconnected", { exact: true }),
				).toBeVisible();
				await page.goto(`${origin}/gallery`);
				await assertPrivate();
				await page.goto(origin + path);
				await expect(page.getByRole("img", { name: /image from job/i })).toBeVisible();
				const media = await ownerRequest(page).get(`${origin}${path}/media`);
				expect(media.status()).toBe(200);
				expect(media.headers()).toMatchObject({
					"content-type": "image/png",
					"cache-control": "private, no-store",
				});
				expect(await media.body()).toEqual(editedPng);
				expect(fixtures.requests.slice(before)).toEqual([]);
				await assertPrivate();
			},
		);
	});
}

test("direct edit guards reject invalid scope and stale authorization before any attempt", async ({
	page,
	browser,
}) => {
	await withEditStudio(
		page,
		"toapis",
		"completed",
		async ({ origin, fixtures, post, cacheHome }) => {
			const before = fixtures.requests.length;
			const pair = [secondSignedReference, signedReference];
			const input = edit("toapis", pair);
			const other = await browser.newContext();
			try {
				for (const route of ["/image/review", "/image/queue"]) {
					const response = await other.request.post(origin + route, {
						headers: { origin },
						data: input,
					});
					expect(response.status()).toBe(401);
				}
			} finally {
				await other.close();
			}
			const review = await readReview(await post("/image/review", input));
			expect(review).toMatchObject({
				requiresConsent: true,
				quote: { status: "known", perRequest: "15.2" },
			});
			const click = { ...input, token: review.token, acceptUnknown: true };
			const key = editOperationKey("toapis");
			const invalidScopes = [
				{ ...click, operationKey: { ...key, operation: "text-to-image" } },
				{ ...click, operationKey: { ...key, operation: "image-layer-decomposition" } },
				{
					...click,
					operationKey: { ...key, route: "POST https://toapis.cn/v1/images/generations" },
				},
				{ ...click, layer_decomposition: true },
				...[
					"https://images.example.test/reference.png",
					"https://ipv4only.arpa/reference.png",
					"https://resolver.arpa/reference.png",
					"https://printer.service.arpa/reference.png",
					"https://localhost/reference.png",
					"https://user@example.test/reference.png",
				].map((url) => ({ ...click, draft: edit("toapis", [secondSignedReference, url]).draft })),
			];
			for (const route of ["/image/review", "/image/queue"]) {
				expect((await post(route, click, "https://elsewhere.example.test")).status()).toBe(403);
				for (const invalid of invalidScopes) {
					expect((await post(route, invalid)).status()).toBe(400);
				}
			}
			expect((await post("/image/queue", { ...click, acceptUnknown: false })).status()).toBe(400);

			// Change the active price evidence while keeping the same draft and credential.
			const cachePath = pricingCachePath(cacheHome, "toapis");
			const cached = await Bun.file(cachePath).json();
			cached.feed.conversion.cacheAgeSeconds = 1;
			await Bun.write(cachePath, JSON.stringify(cached));
			const stalePrice = await post("/image/queue", click);
			expect(stalePrice.status()).toBe(409);
			expect(await stalePrice.json()).toMatchObject({
				error: "stale",
				review: { acceptUnknown: false },
			});
			expect(fixtures.requests.slice(before)).toEqual([]);

			const current = await readReview(await post("/image/review", input));
			const disconnected = await ownerRequest(page).post(
				`${origin}/settings/providers/toapis?/remove`,
				{
					headers: { origin, accept: "text/html" },
					form: { provider: "toapis" },
				},
			);
			expect(disconnected.ok()).toBe(true);
			const staleCredential = await post("/image/queue", { ...click, token: current.token });
			expect(staleCredential.status()).toBe(409);
			const jobs = await page.goto(`${origin}/jobs`);
			expect(jobs?.ok()).toBe(true);
			await expect(page.getByRole("heading", { name: "No jobs yet" })).toBeVisible();
			expect(fixtures.requests.slice(before)).toEqual([]);
		},
	);
});

test("the built app replays a legacy single-reference claim and refreshes unused legacy terms", async ({
	page,
}) => {
	await withEditStudio(
		page,
		"toapis",
		"rejected",
		async ({ origin, cacheHome, fixtures, post, restart, assertPrivate, assertOneSubmission }) => {
			const before = fixtures.requests.length;
			const input = edit("toapis");
			const review = await readReview(await post("/image/review", input));
			const legacy = await restart((directory) =>
				seedLegacyToapisReviews(directory, cacheHome, review.quote, providerPayload("toapis")),
			);
			if (!legacy) throw new Error("Missing legacy Review fixtures.");
			const accepted = { ...input, token: legacy.acceptedToken, acceptUnknown: true };
			const replay = await post("/image/queue", accepted);
			expect(replay.status()).toBe(200);
			expect(await replay.json()).toEqual({ jobId: legacy.acceptedId });
			expect((await post("/image/queue", { ...accepted, acceptUnknown: false })).status()).toBe(
				400,
			);
			const stale = await post("/image/queue", { ...accepted, token: legacy.unusedToken });
			expect(stale.status()).toBe(409);
			const updated = ((await stale.json()) as { review: { token: string } }).review;
			expect(updated).toMatchObject({
				quote: review.quote,
				acceptUnknown: false,
				editDisclosure: expect.arrayContaining([expect.stringMatching(/image links reachable/i)]),
			});
			const refreshed = { ...input, token: updated.token };
			expect((await post("/image/queue", refreshed)).status()).toBe(400);
			await page.goto(`${origin}/jobs`);
			await expect(page.getByRole("article")).toHaveCount(1);
			await expect(
				page.getByText("The provider could not read one or more reference images."),
			).toBeVisible();
			expect(fixtures.requests.slice(before)).toEqual([]);
			const click = { ...refreshed, acceptUnknown: true };
			const queued = await post("/image/queue", click);
			expect(queued.status()).toBe(200);
			const result = await queued.json();
			expect(result).not.toEqual({ jobId: legacy.acceptedId });
			expect(fixtures.submissions).toEqual([providerPayload("toapis")]);
			await restart();
			expect(await (await post("/image/queue", accepted)).json()).toEqual({
				jobId: legacy.acceptedId,
			});
			expect(await (await post("/image/queue", click)).json()).toEqual(result);
			await page.reload();
			await expect(page.getByRole("article")).toHaveCount(2);
			await assertPrivate();
			assertOneSubmission();
		},
	);
});

for (const [provider, outcome, state, message] of [
	["poyo", "rejected", "Submission rejected", /rejected the request parameters/],
	["toapis", "rejected", "Submission rejected", /rejected the request parameters/],
	["poyo", "failed", "Job failed", /provider reported that the job failed/i],
	["toapis", "failed", "Job failed", /provider could not read one or more reference images/i],
	["poyo", "timeout", "May have been submitted", /Check provider history/],
	["toapis", "timeout", "May have been submitted", /Check provider history/],
] as const) {
	test(`${provider} ${outcome} keeps one edit attempt and safe details across restart`, async ({
		page,
	}) => {
		test.setTimeout(60_000);
		await withEditStudio(
			page,
			provider,
			outcome,
			async ({ origin, fixtures, post, restart, assertPrivate, assertOneSubmission }) => {
				const urls = [secondSignedReference, signedReference];
				const input = edit(provider, urls);
				const review = await readReview(await post("/image/review", input));
				const click = { ...input, token: review.token, acceptUnknown: review.requiresConsent };
				const [first, second] = await Promise.all([
					post("/image/queue", click),
					post("/image/queue", click),
				]);
				expect(first.status()).toBe(200);
				expect(second.status()).toBe(200);
				const accepted = await first.json();
				expect(accepted).toHaveProperty("jobId");
				expect(await second.json()).toEqual(accepted);
				expect(fixtures.submissions).toEqual([providerPayload(provider, urls)]);
				const verifyJob = async () => {
					await page.goto(`${origin}/jobs`);
					const article = page.getByRole("article");
					await expect(article).toHaveCount(1);
					await expect(article.getByText(state, { exact: true })).toBeVisible({ timeout: 20_000 });
					await expect(article.getByText(message)).toBeVisible();
					await expect(article.locator("[data-library]")).toHaveCount(0);
					await expect(article.getByRole("button", { name: /download/i })).toHaveCount(0);
					await assertPrivate();
					assertOneSubmission();
				};
				await verifyJob();
				const statusPaths = () =>
					fixtures.requests.filter(({ path }) => path.includes("/status/")).map(({ path }) => path);
				expect(statusPaths()).toEqual(outcome === "failed" ? fixtures.statusPaths : []);
				await page.goto(`${origin}/gallery`);
				await expect(page.getByText(/No saved media yet/)).toBeVisible();
				await assertPrivate();
				await restart();
				await page.goto(`${origin}/sign-in`);
				await expect(page.getByRole("heading", { name: "Studio home", exact: true })).toBeVisible();
				ownerRequest(page).reset();
				const replay = await post("/image/queue", click);
				expect(replay.status()).toBe(200);
				expect(await replay.json()).toEqual(accepted);
				for (const changed of [
					{ ...click, acceptUnknown: !click.acceptUnknown },
					{ ...click, draft: edit(provider, [...urls].reverse()).draft },
					{ ...click, draft: edit(provider, [secondSignedReference, changedReference]).draft },
				]) {
					expect((await post("/image/queue", changed)).status()).toBe(400);
				}
				await verifyJob();
				expect(statusPaths()).toEqual(outcome === "failed" ? fixtures.statusPaths : []);
				expect(fixtures.requests.filter(({ path }) => path === editedImagePath)).toEqual([]);
			},
		);
	});
}

for (const provider of ["poyo", "toapis"] as const) {
	test(`built ${provider} batch queues five ordered edits and saves a successful sibling`, async ({
		page,
	}) => {
		test.setTimeout(110_000);
		await withEditStudio(
			page,
			provider,
			"mixed-batch",
			async ({ origin, fixtures, restart, assertPrivate, rates }) => {
				const initial = fixtures.requests.length;
				await page.setViewportSize({ width: 320, height: 760 });
				await page.clock.setFixedTime(new Date(rates.observedMs + 60_000));
				await page.goto(`${origin}/image`);
				await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
				await page.getByLabel("Operation", { exact: true }).selectOption("edit");
				await chooseReference(page, 1, secondSignedReference);
				await chooseReference(page, 2, signedReference);
				const review = page.getByRole("region", { name: "Review request", exact: true });
				await review.getByRole("tab", { name: "Batch", exact: true }).press("Enter");
				await review.getByLabel("Batch count").selectOption("5");
				await review.getByLabel("Additional attempts per request").selectOption("3");
				await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
				const queue = review.getByRole("button", { name: "Queue 5 requests" });
				await expect(review).toContainText("3 extra attempts per request");
				await expect(review).toContainText(
					provider === "poyo" ? "204 Poyo.ai credits" : "304 ToAPIs credits",
				);
				if (provider === "toapis") {
					await expect(queue).toBeDisabled();
					await review.getByRole("checkbox", { name: /unknown costs/ }).press("Space");
				}
				await expect(queue).toBeEnabled();
				expect(fixtures.requests.slice(initial)).toEqual([]);
				await queue.press("Enter");
				await expect(page).toHaveURL(/\/jobs#job-/);
				const batch = page.getByRole("region", { name: "Image batch", exact: true });
				await expect(batch).toContainText("4 successful · 1 failed", { timeout: 35_000 });
				expect(fixtures.submissions).toEqual(
					Array(5).fill(providerPayload(provider, [secondSignedReference, signedReference])),
				);
				const second = batch.getByRole("region", { name: "Request 2", exact: true });
				await expect(second.getByRole("heading", { level: 3 })).toHaveText(
					"Request 2 · Successful",
				);
				await expect(second.getByRole("heading", { level: 4 })).toHaveText("Attempt 1");
				if (provider === "toapis")
					await expect(batch).toContainText(
						"Total unknown · known subtotal · 22.4 credits · $0.112 USD",
					);
				// Every successful attempt saves without a click.
				const open = second.getByRole("link", { name: "Open saved image" });
				await expect(open).toBeVisible({ timeout: 20_000 });
				await expect(batch.locator("[data-library=saved]")).toHaveCount(4, { timeout: 20_000 });
				await expect(batch.getByRole("button", { name: "Save to Gallery" })).toHaveCount(0);
				const path = await open.getAttribute("href");
				await assertPrivate();
				await restart();
				const before = fixtures.requests.length;
				await ownerRequest(page).post(`${origin}/settings/providers/${provider}?/remove`, {
					headers: { origin, accept: "text/html" },
					form: { provider, jobWarning: "seen" },
				});
				expect(await (await ownerRequest(page).get(`${origin + path}/media`)).body()).toEqual(
					editedPng,
				);
				expect(fixtures.requests.length).toBe(before);
				expect(fixtures.submissions).toHaveLength(5);
			},
		);
	});
}

test("an interrupted built batch recovers only its acknowledged task and never resends the lost POST", async ({
	page,
}) => {
	test.setTimeout(60_000);
	await withEditStudio(
		page,
		"toapis",
		"crash-after-acceptance",
		async ({ origin, post, fixtures, restart, assertPrivate }) => {
			const draft = {
				...edit("toapis", [signedReference, secondSignedReference]),
				count: 3,
				retryLimit: 3,
			};
			const terms = await readReview(await post("/image/review", draft));
			const click = { ...draft, token: terms.token, acceptUnknown: true };
			const response = await post("/image/queue", click);
			const claim = await response.json();
			await expect.poll(() => fixtures.submissions.length).toBe(2);
			await restart();
			expect(await (await post("/image/queue", click)).json()).toEqual(claim);
			await page.goto(`${origin}/jobs`);
			const batch = page.getByRole("region", { name: "Image batch", exact: true });
			await expect(batch).toContainText(
				"1 successful · 0 failed · 0 rejected · 1 uncertain · 1 unsent",
				{ timeout: 20_000 },
			);
			await expect(batch.getByRole("region", { name: "Request 2" })).toContainText(
				"May have been submitted",
			);
			await expect(batch.getByRole("region", { name: "Request 3" })).toContainText(
				"0 of 4 attempts used",
			);
			expect(fixtures.submissions).toHaveLength(2);
			expect(
				fixtures.requests
					.filter((r) => r.path.includes("/status/"))
					.every((r) => r.path === fixtures.statusPaths[0]),
			).toBe(true);
			await assertPrivate();
		},
	);
});

for (const provider of ["toapis", "poyo"] as const) {
	test(`built ${provider} queues five text generations with zero extra attempts`, async ({
		page,
	}) => {
		await withEditStudio(
			page,
			provider,
			"completed",
			async ({ post, fixtures, origin, assertPrivate }) => {
				const draft = {
					draft: { ...createSeedreamDraft(provider), prompt },
					count: 5,
					retryLimit: 0,
					acceptUnknown: false,
				};
				const traffic = fixtures.requests.length;
				const terms = await readReview(await post("/image/review", draft));
				expect(fixtures.requests.length).toBe(traffic);
				const click = { ...draft, token: terms.token, acceptUnknown: terms.requiresConsent };
				for (const tamper of [{ count: 4 }, { retryLimit: 1 }])
					expect((await post("/image/queue", { ...click, ...tamper })).status()).toBe(400);
				const responses = await Promise.all([
					post("/image/queue", click),
					post("/image/queue", click),
				]);
				expect(await responses[0].json()).toEqual(await responses[1].json());
				await page.goto(`${origin}/jobs`);
				await expect(page.getByRole("region", { name: "Image batch" })).toContainText(
					"5 successful",
					{ timeout: 22_000 },
				);
				expect(fixtures.submissions).toHaveLength(5);
				for (const payload of fixtures.submissions)
					expect(payload).toMatchObject(provider === "poyo" ? { input: { prompt } } : { prompt });
				expect(JSON.stringify(fixtures.submissions)).not.toContain("image_urls");
				await assertPrivate();
			},
		);
	});
}
