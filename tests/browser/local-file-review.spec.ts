import { randomBytes } from "node:crypto";
import { expect, type Page, type Route } from "@playwright/test";
import sharp from "sharp";
import { cmykJpeg, markedFile } from "../fixtures/local-image";
import { writeReviewPricing } from "../fixtures/review-pricing";
import { toapisFeed, toapisSnapshot } from "../fixtures/toapis-feed";
import { acceptSeedreamCosts, prompt, uploadConsent, withEditStudio } from "./edit-studio-fixture";
import { ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

// A JPEG with an APP9 segment the cleaner cannot classify. An original may carry it.
async function vendorJpeg() {
	const jpeg = await sharp({
		create: { width: 24, height: 16, channels: 3, background: "#406080" },
	})
		.jpeg()
		.toBuffer();
	const payload = Buffer.from("vendor-specific\0data");
	const header = Buffer.from([0xff, 0xe9, 0, 0]);
	header.writeUInt16BE(payload.length + 2, 2);
	return {
		name: "vendor.jpg",
		mimeType: "image/jpeg",
		buffer: Buffer.concat([jpeg.subarray(0, 2), header, payload, jpeg.subarray(2)]),
	};
}

async function openEdit(page: Page, origin: string) {
	await page.goto(`${origin}/image`);
	await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
	await page.getByLabel("Operation", { exact: true }).selectOption("edit");
	const file = page.getByLabel("Reference image 1", { exact: true });
	const review = page.getByRole("region", { name: "Review request", exact: true });
	return {
		file,
		review,
		inspect: review.getByRole("button", { name: "Review request", exact: true }),
		queue: review.getByRole("button", { name: "Queue 1 request" }),
	};
}

// The owner changes the setting in another tab; this tab is then shown again.
async function changeElsewhere(page: Page, origin: string, enabled: boolean) {
	const { revision } = await (
		await ownerRequest(page).get(`${origin}/settings/privacy/state`)
	).json();
	const saved = await ownerRequest(page).post(`${origin}/settings/privacy?/cleaning`, {
		headers: { origin, accept: "text/html" },
		form: { expectedRevision: String(revision), ...(enabled ? { enabled: "on" } : {}) },
	});
	expect(saved.ok()).toBe(true);
}
const shown = (page: Page) =>
	page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

// Hold the next staging response until `release()`. Its request reaches the server at once.
async function holdNextStaging(page: Page) {
	const arrived = Promise.withResolvers<void>();
	const released = Promise.withResolvers<void>();
	let held = false;
	await page.route("**/image/files/*", async (route) => {
		if (route.request().method() !== "POST" || held) return route.fallback();
		held = true;
		const response = await route.fetch();
		arrived.resolve();
		await released.promise;
		await route.fulfill({ response });
	});
	return { arrived: arrived.promise, release: () => released.resolve() };
}
const cleanedHelp = (page: Page) => page.getByText(/Siluet cleans before upload/);

test("a file the cleaner declines is checked unchanged after cleaning is turned off elsewhere", async ({
	page,
}) => {
	await withEditStudio(page, "toapis", "completed", async ({ origin }) => {
		const { file } = await openEdit(page, origin);
		const posts: string[] = [];
		page.on("request", (request) => {
			if (request.method() === "POST" && /\/image\/files\/[^/]+$/.test(request.url()))
				posts.push(request.url());
		});
		await file.setInputFiles(await vendorJpeg());
		await expect(file).toHaveAccessibleDescription(/unclassified or unreadable metadata/);
		expect(posts).toHaveLength(1);
		// Shown again with no change: nothing is prepared again.
		await shown(page);
		await page.waitForTimeout(300);
		expect(posts).toHaveLength(1);
		await changeElsewhere(page, origin, false);
		await shown(page);
		await expect(file).toHaveAccessibleDescription(/File checked · Not cleaned\./);
		expect(posts).toHaveLength(2);
	});
});

test("showing the tab with no change keeps an active Review and its consent", async ({ page }) => {
	await withEditStudio(page, "toapis", "completed", async ({ origin }) => {
		const { file, inspect, queue } = await openEdit(page, origin);
		await file.setInputFiles(await markedFile("png"));
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./);
		await inspect.press("Enter");
		await acceptSeedreamCosts(page);
		await expect(queue).toBeEnabled();
		await shown(page);
		await page.waitForTimeout(300);
		await expect(uploadConsent(page)).toBeChecked();
		await expect(queue).toBeEnabled();
	});
});

test("an unpriced ToAPIs edit asks for the unknown upload and edit charges", async ({ page }) => {
	await withEditStudio(page, "toapis", "completed", async ({ origin, cacheHome, fixtures }) => {
		await writeReviewPricing(
			cacheHome,
			0,
			undefined,
			{},
			toapisFeed({
				...toapisSnapshot,
				rates: toapisSnapshot.rates.filter(
					(rate) => rate.model !== "doubao-seedream-5-5" || rate.tier.resolution !== "3K",
				),
			}),
		);
		const before = fixtures.requests.length;
		const { file, inspect, queue } = await openEdit(page, origin);
		await file.setInputFiles(await markedFile("png"));
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./);
		await inspect.press("Enter");
		await expect(uploadConsent(page)).not.toBeChecked();
		await uploadConsent(page).check();
		await expect(queue).toBeDisabled();
		const edit = page.getByRole("checkbox", {
			name: "I accept the unknown cost on the standard route or a fallback.",
			exact: true,
		});
		await edit.check();
		await expect(queue).toBeEnabled();
		await uploadConsent(page).uncheck();
		await expect(queue).toBeDisabled();
		expect(fixtures.requests).toHaveLength(before);
	});
});

test("a setting change after Review prepares the file again and clears consent", async ({
	page,
}) => {
	await withEditStudio(page, "toapis", "completed", async ({ origin, fixtures }) => {
		const { file, inspect, queue, review } = await openEdit(page, origin);
		await file.setInputFiles(await markedFile("jpeg"));
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./);
		await inspect.press("Enter");
		await acceptSeedreamCosts(page);
		await changeElsewhere(page, origin, false);
		// Queue finds the Review stale, sends nothing and prepares the file under the new setting.
		await queue.press("Enter");
		await expect(file).toHaveAccessibleDescription(/File checked · Not cleaned\./);
		await expect(uploadConsent(page)).toHaveCount(0);
		expect(fixtures.uploads).toHaveLength(0);
		await inspect.press("Enter");
		await expect(
			review.getByRole("list", { name: "Provider disclosure" }).getByText(/^Not cleaned\./),
		).toBeVisible();
	});
});

// Discard the response only after the server has claimed the request.
async function loseQueueResponses(page: Page, count: number) {
	const bodies: string[] = [];
	const jobs: string[] = [];
	await page.route("**/image/file-queue", async (route) => {
		bodies.push(route.request().postData() ?? "");
		const response = await route.fetch();
		const { jobId } = await response.json();
		jobs.push(jobId);
		if (jobs.length <= count) return route.abort();
		return route.fulfill({ response });
	});
	return async () => {
		expect(jobs[0]).toEqual(expect.any(String));
		await viewQueuedJob(page, jobs[0]);
		expect(jobs).toEqual(Array(count + 1).fill(jobs[0]));
		expect(bodies).toEqual(Array(count + 1).fill(bodies[0]));
		await expect(page.getByRole("heading", { name: "Job 1 of 1", exact: true })).toBeVisible();
		await expect(page.getByRole("article")).toHaveCount(1);
	};
}

test("a lost Queue response keeps the request, and Retry sends exactly it again", async ({
	page,
}) => {
	await withEditStudio(page, "toapis", "completed", async ({ origin, fixtures }) => {
		const { file, inspect, queue, review } = await openEdit(page, origin);
		await file.setInputFiles(await markedFile("png"));
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./);
		await inspect.press("Enter");
		await acceptSeedreamCosts(page);
		const verifyReplay = await loseQueueResponses(page, 1);
		await queue.press("Enter");
		await expect(review.getByRole("status")).toContainText("Queue confirmation is unavailable");
		await review.getByRole("button", { name: "Retry", exact: true }).press("Enter");
		await verifyReplay();
		await expect.poll(() => fixtures.uploads.length, { timeout: 20_000 }).toBe(1);
	});
});

test("Retry's answers stay beside Retry and only a definite refusal drops the request", async ({
	page,
}) => {
	await withEditStudio(page, "toapis", "completed", async ({ origin, fixtures }) => {
		const { file, inspect, queue, review } = await openEdit(page, origin);
		await file.setInputFiles(await markedFile("png"));
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./);
		await inspect.press("Enter");
		await acceptSeedreamCosts(page);
		const answers: (Parameters<Route["fulfill"]>[0] | "lost")[] = [
			{ status: 503, contentType: "application/json", body: JSON.stringify({ error: "closing" }) },
			{ status: 409, body: "" },
			{ status: 409, contentType: "application/json", body: JSON.stringify({ error: "stale" }) },
			"lost",
			{
				status: 413,
				contentType: "application/json",
				body: JSON.stringify({ error: "limit", provider: "toapis", limit: 30e6, size: 31e6 }),
			},
			"lost",
			{
				status: 503,
				contentType: "application/json",
				body: JSON.stringify({
					error: "signing-key",
					refused: "Nothing was sent. Restart Siluet.",
				}),
			},
		];
		let lost = true;
		await page.route("**/image/file-queue", (route) => {
			if (lost) {
				lost = false;
				return route.abort();
			}
			const answer = answers.shift();
			if (answer === "lost") return route.abort();
			return answer ? route.fulfill(answer) : route.fallback();
		});
		await queue.press("Enter");
		await expect(review.getByRole("status")).toContainText("Queue confirmation is unavailable");
		// The earlier request carries the cleaned copy; the form now prepares an original.
		await changeElsewhere(page, origin, false);
		await shown(page);
		await expect(file).toHaveAccessibleDescription(/File checked · Not cleaned\./);
		const retry = review.getByRole("button", { name: "Retry", exact: true });
		// Shutting down sends nothing for this Retry; the earlier request may still be in Jobs.
		await retry.press("Enter");
		await expect(
			review.getByText(
				"Siluet is shutting down · this Retry sent nothing. Check Jobs after it restarts, or Retry then.",
			),
		).toBeVisible();
		// An answer that cannot be read is not a refusal.
		await retry.press("Enter");
		await expect(review.getByText("Queue confirmation is unavailable")).toBeVisible();
		await expect(retry).toBeVisible();
		// A stale answer to a Retry clears only the earlier request, beside Retry.
		await retry.press("Enter");
		await expect(review.getByText("The earlier request was not queued.")).toBeVisible();
		await expect(retry).toHaveCount(0);
		// The refusal concerns the earlier request; this form's status and Review stay.
		await expect(review.getByRole("status")).toHaveText(
			"Review the completed request to confirm its current terms.",
		);
		await expect(inspect).toBeEnabled();
		// A limit refusal is final for a Retry too.
		await inspect.press("Enter");
		await acceptSeedreamCosts(page);
		await queue.press("Enter");
		await expect(retry).toBeVisible();
		await retry.press("Enter");
		await expect(
			review.getByText(
				"ToAPIs accepts files up to 30.0 MB; this file is 31.0 MB. Export a smaller image.",
			),
		).toBeVisible();
		await expect(retry).toHaveCount(0);
		// So is a claim that the changed signing key refused. A newer Review stays.
		await inspect.press("Enter");
		await acceptSeedreamCosts(page);
		await queue.press("Enter");
		await expect(retry).toBeVisible();
		await inspect.press("Enter");
		await acceptSeedreamCosts(page);
		await retry.press("Enter");
		await expect(review.getByText("Nothing was sent. Restart Siluet.")).toBeVisible();
		await expect(retry).toHaveCount(0);
		await expect(queue).toBeEnabled();
		expect(fixtures.uploads).toHaveLength(0);
	});
});

test("a provider that cannot be reached is reported without preparing the file again", async ({
	page,
}) => {
	await withEditStudio(page, "toapis", "completed", async ({ origin, fixtures }) => {
		const { file, inspect, queue, review } = await openEdit(page, origin);
		const staging: string[] = [];
		page.on("request", (request) => {
			if (request.method() === "POST" && /\/image\/files\/[^/]+$/.test(request.url()))
				staging.push(request.url());
		});
		await file.setInputFiles(await markedFile("png"));
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./);
		const unavailable = {
			status: 503,
			contentType: "application/json",
			body: JSON.stringify({ error: "unavailable" }),
		};
		let refuseReview = true;
		await page.route("**/image/file-review", (route) =>
			refuseReview ? route.fulfill(unavailable) : route.fallback(),
		);
		await inspect.press("Enter");
		await expect(review.getByRole("status")).toHaveText(
			"Review is unavailable. Nothing was sent. Check the provider connection and try again.",
		);
		refuseReview = false;
		await inspect.press("Enter");
		await acceptSeedreamCosts(page);
		await page.route("**/image/file-queue", (route) => route.fulfill(unavailable));
		await queue.press("Enter");
		await expect(review.getByRole("status")).toHaveText(
			"Queue is unavailable. Nothing was sent. Check the provider connection and try again.",
		);
		await expect(uploadConsent(page)).toBeChecked();
		expect(staging).toHaveLength(1);
		expect(fixtures.uploads).toHaveLength(0);
	});
});

test("a single WebP keeps the URL-only reason", async ({ page }) => {
	await withEditStudio(page, "toapis", "completed", async ({ origin }) => {
		const { file, queue, inspect } = await openEdit(page, origin);
		const webp = await sharp({
			create: { width: 4, height: 4, channels: 3, background: "white" },
		})
			.webp()
			.toBuffer();
		await file.setInputFiles({ name: "photo.webp", mimeType: "image/webp", buffer: webp });
		await expect(queue).toHaveAccessibleDescription(/1–10 public image URLs/i);
		await expect(inspect).toHaveCount(0);
	});
});

test("a change elsewhere during preparation, then a refusal, describes the new mode", async ({
	page,
}) => {
	await withEditStudio(page, "toapis", "completed", async ({ origin }) => {
		await changeElsewhere(page, origin, false);
		const { file } = await openEdit(page, origin);
		await expect(page.getByText(/Siluet checks and sends unchanged before upload/)).toBeVisible();
		const staging = await holdNextStaging(page);
		await file.setInputFiles({
			name: "cmyk.jpg",
			mimeType: "image/jpeg",
			buffer: await cmykJpeg(),
		});
		// Admitted with cleaning off; cleaning is turned on before its refusal arrives.
		await staging.arrived;
		await changeElsewhere(page, origin, true);
		await shown(page);
		await expect(cleanedHelp(page)).toBeVisible();
		staging.release();
		await expect(file).toHaveAccessibleDescription(/unsupported image coding/);
		await expect(cleanedHelp(page)).toBeVisible();
	});
});

test("a copy prepared again after a stale Queue shows the current mode while it prepares", async ({
	page,
}) => {
	await withEditStudio(page, "toapis", "completed", async ({ origin, fixtures }) => {
		const { file, inspect, queue } = await openEdit(page, origin);
		await file.setInputFiles(await markedFile("png"));
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./);
		await inspect.press("Enter");
		await acceptSeedreamCosts(page);
		await changeElsewhere(page, origin, false);
		const staging = await holdNextStaging(page);
		await queue.press("Enter");
		await staging.arrived;
		// Browser interception may hold the upload events even after route.fetch() has staged it.
		await expect(file).toHaveAccessibleDescription(
			/unchanged before upload\..* (Sending to Siluet|Waiting for Siluet)/,
		);
		staging.release();
		await expect(file).toHaveAccessibleDescription(/File checked · Not cleaned\./);
		expect(fixtures.uploads).toHaveLength(0);
	});
});

test("a renewal that learns of a later change prepares again instead of showing the earlier mode's refusal", async ({
	page,
}) => {
	await withEditStudio(page, "toapis", "completed", async ({ origin, fixtures }) => {
		await changeElsewhere(page, origin, false);
		const { file, inspect, queue } = await openEdit(page, origin);
		await file.setInputFiles(await vendorJpeg());
		await expect(file).toHaveAccessibleDescription(/File checked · Not cleaned\./);
		await inspect.press("Enter");
		await acceptSeedreamCosts(page);
		// Cleaning is turned on elsewhere: Queue finds the Review stale and the file is
		// prepared again. The renewal's own settings check answers only after cleaning
		// was turned off again, and the cleaner's refusal arrives after that.
		await changeElsewhere(page, origin, true);
		const read = Promise.withResolvers<void>();
		const answered = Promise.withResolvers<void>();
		await page.route("**/settings/privacy/state", async (route) => {
			await read.promise;
			await route.fulfill({ response: await route.fetch() });
			answered.resolve();
		});
		const staging = await holdNextStaging(page);
		await queue.press("Enter");
		await staging.arrived;
		await changeElsewhere(page, origin, false);
		read.resolve();
		await answered.promise;
		staging.release();
		await expect(file).toHaveAccessibleDescription(/File checked · Not cleaned\./);
		expect(fixtures.uploads).toHaveLength(0);
	});
});

test("a renewal whose settings check answers after the earlier mode's refusal prepares again", async ({
	page,
}) => {
	await withEditStudio(page, "toapis", "completed", async ({ origin, fixtures }) => {
		await changeElsewhere(page, origin, false);
		const { file, inspect, queue } = await openEdit(page, origin);
		await file.setInputFiles(await vendorJpeg());
		await expect(file).toHaveAccessibleDescription(/File checked · Not cleaned\./);
		await inspect.press("Enter");
		await acceptSeedreamCosts(page);
		await changeElsewhere(page, origin, true);
		const read = Promise.withResolvers<void>();
		await page.route("**/settings/privacy/state", async (route) => {
			await read.promise;
			await route.fulfill({ response: await route.fetch() });
		});
		// Queue finds the Review stale; the cleaner refuses under the new mode first.
		await queue.press("Enter");
		await expect(file).toHaveAccessibleDescription(/unclassified or unreadable metadata/);
		// Cleaning is turned off again before the renewal's own settings check answers.
		await changeElsewhere(page, origin, false);
		read.resolve();
		await expect(file).toHaveAccessibleDescription(/File checked · Not cleaned\./);
		expect(fixtures.uploads).toHaveLength(0);
	});
});

test("a refused Retry keeps a newer Review and its consent", async ({ page }) => {
	await withEditStudio(page, "toapis", "completed", async ({ origin, fixtures }) => {
		const { file, inspect, queue, review } = await openEdit(page, origin);
		await file.setInputFiles(await markedFile("png"));
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./);
		await inspect.press("Enter");
		await acceptSeedreamCosts(page);
		// The Queue request never reaches the server, and its answer is lost.
		let lost = true;
		await page.route("**/image/file-queue", (route) => {
			if (!lost) return route.fallback();
			lost = false;
			return route.abort();
		});
		await queue.press("Enter");
		await expect(review.getByRole("status")).toContainText("Queue confirmation is unavailable");
		await changeElsewhere(page, origin, false);
		await shown(page);
		await expect(file).toHaveAccessibleDescription(/File checked · Not cleaned\./);
		await inspect.press("Enter");
		await acceptSeedreamCosts(page);
		await expect(queue).toBeEnabled();
		const retry = review.getByRole("button", { name: "Retry", exact: true });
		await retry.press("Enter");
		await expect(review.getByText("The earlier request was not queued.")).toBeVisible();
		await expect(retry).toHaveCount(0);
		await expect(uploadConsent(page)).toBeChecked();
		await expect(queue).toBeEnabled();
		expect(fixtures.uploads).toHaveLength(0);
		await queue.press("Enter");
		await viewQueuedJob(page);
		await expect.poll(() => fixtures.uploads.length, { timeout: 20_000 }).toBe(1);
	});
});

test("Retry after an edit resends the earlier request and says so", async ({ page }) => {
	await withEditStudio(page, "toapis", "completed", async ({ origin, fixtures }) => {
		const { file, inspect, queue, review } = await openEdit(page, origin);
		await file.setInputFiles(await markedFile("png"));
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./);
		await inspect.press("Enter");
		await acceptSeedreamCosts(page);
		const verifyReplay = await loseQueueResponses(page, 2);
		await queue.press("Enter");
		await expect(review.getByRole("status")).toContainText("Queue confirmation is unavailable");
		const promptBox = page.getByRole("textbox", { name: "Prompt", exact: true });
		await promptBox.fill(`${prompt} Then add a lamp.`);
		const retry = review.getByRole("button", { name: "Retry", exact: true });
		await expect(retry).toHaveAccessibleDescription(/Retry sends the same Queue request/);
		// With no valid request in the composer, a Retry's lost answer is still reported.
		await promptBox.fill("");
		await retry.press("Enter");
		await expect(review.getByText(/^Queue confirmation is unavailable/)).toBeVisible();
		await retry.press("Enter");
		await verifyReplay();
		await expect.poll(() => fixtures.uploads.length, { timeout: 20_000 }).toBe(1);
	});
});

test("Poyo.ai's file limit is explained before anything is sent", async ({ page }) => {
	await withEditStudio(page, "poyo", "completed", async ({ origin, fixtures }) => {
		const { file, inspect, review } = await openEdit(page, origin);
		// Noise does not compress: about 11.4 MB as a PNG, over Poyo.ai's 10 MB.
		const [width, height] = [1900, 2000];
		const noisy = await sharp(randomBytes(width * height * 3), {
			raw: { width, height, channels: 3 },
		})
			.png({ compressionLevel: 0 })
			.toBuffer();
		await file.setInputFiles({ name: "noise.png", mimeType: "image/png", buffer: noisy });
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./, { timeout: 30_000 });
		const requests = fixtures.requests.length;
		await inspect.press("Enter");
		await expect(review.getByRole("status")).toHaveText(
			/^Poyo\.ai accepts files up to 10\.0 MB; the cleaned copy in reference 1 is 11\.\d MB\. Choose ToAPIs or export a smaller image\.$/,
		);
		expect(fixtures.requests.length).toBe(requests);
		expect(fixtures.uploads).toHaveLength(0);
	});
});

test("showing the tab after a change elsewhere renews the copy and clears an active Review's consent", async ({
	page,
}) => {
	await withEditStudio(page, "toapis", "completed", async ({ origin, fixtures }) => {
		const { file, inspect, queue } = await openEdit(page, origin);
		await file.setInputFiles(await markedFile("png"));
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./);
		await inspect.press("Enter");
		await acceptSeedreamCosts(page);
		await expect(queue).toBeEnabled();
		await changeElsewhere(page, origin, false);
		await shown(page);
		await expect(file).toHaveAccessibleDescription(/File checked · Not cleaned\./);
		await expect(uploadConsent(page)).toHaveCount(0);
		await expect(queue).toBeDisabled();
		await expect(inspect).toBeEnabled();
		expect(fixtures.uploads).toHaveLength(0);
	});
});

test("a Review answer that arrives after the copy was prepared again is dropped", async ({
	page,
}) => {
	await withEditStudio(page, "toapis", "completed", async ({ origin }) => {
		const { file, inspect, queue } = await openEdit(page, origin);
		const staging: string[] = [];
		page.on("request", (request) => {
			if (request.method() === "POST" && /\/image\/files\/[^/]+$/.test(request.url()))
				staging.push(request.url());
		});
		await file.setInputFiles(await markedFile("png"));
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./);
		const arrived = Promise.withResolvers<void>();
		const released = Promise.withResolvers<void>();
		const answered = Promise.withResolvers<number>();
		await page.route("**/image/file-review", async (route) => {
			// The Review of the earlier copy reaches the server only after the change, which
			// answers it as stale. Acting on that answer would prepare the new copy again.
			arrived.resolve();
			await released.promise;
			const response = await route.fetch();
			await route.fulfill({ response });
			answered.resolve(response.status());
		});
		await inspect.press("Enter");
		await arrived.promise;
		await changeElsewhere(page, origin, false);
		await shown(page);
		await expect(file).toHaveAccessibleDescription(/File checked · Not cleaned\./);
		expect(staging).toHaveLength(2);
		released.resolve();
		expect(await answered.promise).toBe(409);
		await expect(inspect).toBeEnabled();
		await page.waitForTimeout(500);
		expect(staging).toHaveLength(2);
		await expect(file).toHaveAccessibleDescription(/File checked · Not cleaned\./);
		await expect(uploadConsent(page)).toHaveCount(0);
		await expect(queue).toBeDisabled();
	});
});

test("a claimed request whose answer was lost replays exactly after a change elsewhere", async ({
	page,
}) => {
	await withEditStudio(page, "toapis", "completed", async ({ origin, fixtures }) => {
		const { file, inspect, queue, review } = await openEdit(page, origin);
		await file.setInputFiles(await markedFile("png"));
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./);
		await inspect.press("Enter");
		await acceptSeedreamCosts(page);
		const verifyReplay = await loseQueueResponses(page, 1);
		await queue.press("Enter");
		await expect(review.getByRole("status")).toContainText("Queue confirmation is unavailable");
		await changeElsewhere(page, origin, false);
		await shown(page);
		await expect(file).toHaveAccessibleDescription(/File checked · Not cleaned\./);
		await review.getByRole("button", { name: "Retry", exact: true }).press("Enter");
		await verifyReplay();
		await expect.poll(() => fixtures.uploads.length, { timeout: 20_000 }).toBe(1);
		// The claimed job keeps the cleaned copy it reviewed.
		const sent = Buffer.from(await fixtures.uploads[0].file.arrayBuffer());
		expect(sent.includes(Buffer.from("private-local-image-comment"))).toBe(false);
	});
});
