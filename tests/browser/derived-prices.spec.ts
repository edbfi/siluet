// Derived Poyo.ai rows quote the bundled published prices in the built app (G7b, G7c), from the pair
// embedded in the build and from the bundled pair reconfirmed now. A priced video queues without
// unknown-price consent; a refreshed feed without its basis leaves Review asking for it.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import bundled from "../../pricing/v1/poyo.json";
import { imageJobStore } from "../../src/lib/server/db/image-job-store";
import { openInstallation } from "../../src/lib/server/db/installation";
import { d4Acknowledgement } from "../../src/lib/shared/media-catalog/filtering";
import { creditUnits, formatCredits } from "../../src/lib/shared/pricing/decimal";
import { writeBundledPricing } from "../fixtures/derived-pricing";
import { markedFile } from "../fixtures/local-image";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { claimOwner, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

const task = "poyo_priced_video_1";
/** Credits as Review prints them: a bundled rate times its billed seconds. */
const credits = (rate: string, seconds = 1) => formatCredits(creditUnits(rate) * BigInt(seconds));
/** Flare's reserve at 4K, quality high: the composer's starting cell, its largest tier (G16). */
const flareReserve = bundled.rates["gpt-image-2.5-flare"].table["4K"].high;
/** MiniMax's edit at 4K, its largest tier (G16), with three references charged on top. */
const minimaxEdit = (() => {
	const rate = bundled.rates["minimax-h3-image:reference-image-edit"];
	return formatCredits(creditUnits(rate.table["4K"]) + creditUnits(rate.perReference) * 3n);
})();

/**
 * A studio on offline Poyo.ai fixtures, signed in. `cached` writes the reconfirmed pair first, or
 * the feed alone without `basis`; `shipped` leaves the cache empty and sets the server's clock to
 * the bundle's confirmation, so Review quotes from the pair embedded in the build.
 */
async function pricedStudio(page: Page, pricing: "cached" | "no-basis" | "shipped") {
	const directory = await createOwnerDirectory();
	const cacheHome = await mkdtemp(join(tmpdir(), "siluet-derived-pricing-"));
	if (pricing !== "shipped") await writeBundledPricing(cacheHome, { basis: pricing === "cached" });
	const submitted: unknown[] = [];
	const fixtures = startProviderFixtures(async (request, path) => {
		if (path === "/poyo/submit") {
			submitted.push(await request.json());
			return Response.json({ code: 200, data: { task_id: task, status: "not_started" } });
		}
		if (path === `/poyo/status/${task}`)
			return Response.json({ code: 200, data: { task_id: task, status: "running" } });
		return null;
	});
	const server = await startStudio(directory, "0", false, {
		...fixtures.env,
		XDG_CACHE_HOME: cacheHome,
		...(pricing === "shipped" && {
			SILUET_TEST_PROVIDER_TIME: String(Date.parse(bundled.confirmedAt)),
		}),
	});
	const { origin } = server.origin;
	await expect.poll(server.token).not.toBe("");
	await claimOwner(page, server, crypto.randomUUID());
	const connected = await ownerRequest(page).post(`${origin}/settings/providers/poyo?/connect`, {
		headers: { origin, accept: "text/html" },
		form: { provider: "poyo", key: providerFixtureKeys.poyo },
	});
	expect(connected.ok()).toBe(true);
	return {
		origin,
		submitted,
		directory,
		async stop() {
			await server.stop();
			await fixtures.stop();
			await rm(directory, { recursive: true, force: true });
			await rm(cacheHome, { recursive: true, force: true });
		},
		stopServer: () => server.stop(),
	};
}

async function chooseVideo(page: Page, origin: string, model: string) {
	await page.goto(`${origin}/video`);
	await page.getByLabel("Video model and provider").selectOption(model);
	await expect(page.getByRole("heading", { name: `${model} · Poyo.ai` })).toBeVisible();
	await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("A lighthouse at dusk");
}

test("a priced derived video shows its estimate and queues one POST without unknown-price consent", async ({
	page,
}) => {
	test.setTimeout(120_000);
	const studio = await pricedStudio(page, "cached");
	try {
		// The composer starts on 1080p, one request.
		const perRequest = credits(bundled.rates["veo3.1-lite"].table["1080p"]);
		await chooseVideo(page, studio.origin, "veo3.1-lite");
		const review = page.getByRole("region", { name: "Review", exact: true });
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		await expect(
			review.getByText(`Estimated ${perRequest} Poyo.ai credits`, { exact: false }),
		).toBeVisible();
		await expect(review.getByText(/^Total unknown\./)).toHaveCount(0);
		await review
			.getByRole("checkbox", { name: "I accept the estimate and Gallery Save limitations." })
			.check();
		await review.getByRole("button", { name: "Queue 1 request" }).press("Enter");
		await viewQueuedJob(page);
		await expect.poll(() => studio.submitted.length).toBe(1);
		await studio.stopServer();
		const db = await openInstallation(studio.directory);
		try {
			const [job] = await imageJobStore(db).list();
			expect(job).toMatchObject({ model: "veo3.1-lite", accepted_unknown: 0 });
			expect(JSON.parse(job.quote)).toMatchObject({ status: "known", perRequest });
		} finally {
			await db.close();
		}
		expect(studio.submitted).toHaveLength(1);
	} finally {
		await studio.stop();
	}
});

test("Seedance 2 at 480p for 5 s and Recraft V4.1 quote from the bundle as shipped, and Recraft expects WebP", async ({
	page,
}) => {
	test.setTimeout(90_000);
	const studio = await pricedStudio(page, "shipped");
	try {
		await chooseVideo(page, studio.origin, "seedance-2");
		// The row opens at 1080p (G16); this quote is 480p's.
		await page.getByRole("combobox", { name: "Resolution" }).selectOption("480p");
		await page.getByRole("combobox", { name: "Duration (seconds)" }).selectOption("5");
		const review = page.getByRole("region", { name: "Review", exact: true });
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		const seedance = credits(bundled.rates["seedance-2"].table["480p"], 5);
		await expect(
			review.getByText(`Estimated ${seedance} Poyo.ai credits`, { exact: false }),
		).toBeVisible();

		await page.goto(`${studio.origin}/image`);
		await page.getByLabel("Model", { exact: true }).selectOption("poyo:recraft-v4.1");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("A lighthouse at dusk");
		const imageReview = page.getByRole("region", { name: "Review request" });
		await imageReview.getByRole("button", { name: "Review request" }).click();
		const recraft = bundled.rates["recraft-v4.1"].credits;
		await expect(
			imageReview.getByText(`Estimated ${recraft} Poyo.ai credits per request`),
		).toBeVisible();
		// Recraft V4.1 has no output format option, and its spec says it returns WebP.
		const expected = imageReview.locator("[data-studio-expected-type]");
		await expect(expected.locator("p").first()).toHaveText(
			"WebP, as the provider documents for this model.",
		);
		await expect(expected).not.toContainText("provider's choice");
		expect(studio.submitted).toEqual([]);
	} finally {
		await studio.stop();
	}
});

test("a refreshed feed without its price basis leaves a derived video's total unknown and asks consent", async ({
	page,
}) => {
	test.setTimeout(90_000);
	const studio = await pricedStudio(page, "no-basis");
	try {
		await chooseVideo(page, studio.origin, "veo3.1-lite");
		const review = page.getByRole("region", { name: "Review", exact: true });
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		await expect(review.getByText(/^Total unknown\./)).toBeVisible();
		await expect(
			review.getByRole("checkbox", {
				name: "I accept the unknown price and Gallery Save limitations.",
			}),
		).toBeVisible();
		expect(studio.submitted).toEqual([]);
	} finally {
		await studio.stop();
	}
});

test("Flare's published reserve quotes as at most its cell, needs no consent, and Jobs keeps it", async ({
	page,
}) => {
	test.setTimeout(120_000);
	const studio = await pricedStudio(page, "cached");
	try {
		await page.goto(`${studio.origin}/image`);
		await page.getByLabel("Model", { exact: true }).selectOption("poyo:gpt-image-2.5-flare");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("A lighthouse at dusk");
		// The composer starts on 1:1 at 4K, its largest tier (G16), quality high.
		await expect(page.getByLabel("Size", { exact: true })).toHaveValue("1:1");
		await expect(page.getByLabel("Resolution", { exact: true })).toHaveValue("4K");
		await expect(page.getByLabel("Quality", { exact: true })).toHaveValue("high");
		const review = page.getByRole("region", { name: "Review request" });
		await review.getByRole("button", { name: "Review request" }).click();
		await expect(
			review.getByText(`At most ${flareReserve} Poyo.ai credits per request`),
		).toBeVisible();
		await expect(review.locator("[data-studio-reserve]")).toHaveText(
			"Poyo.ai reserves this amount when it accepts the request. If the request succeeds, it charges the lower of this amount and the usage it measures.",
		);
		await expect(review.getByText(/^Rates dated/)).toBeVisible();
		// The acknowledgement is the only checkbox: a maximum needs no unknown-price consent.
		await expect(review.getByRole("checkbox")).toHaveCount(1);
		await review.getByLabel(d4Acknowledgement("both"), { exact: true }).check();
		await review.getByRole("button", { name: "Queue 1 request" }).click();
		await viewQueuedJob(page);
		await expect(page.getByText(`At most ${flareReserve} Poyo.ai credits`)).toBeVisible();
		await expect.poll(() => studio.submitted.length).toBe(1);
		await studio.stopServer();
		const db = await openInstallation(studio.directory);
		try {
			const [job] = await imageJobStore(db).list();
			expect(job).toMatchObject({ model: "gpt-image-2.5-flare", accepted_unknown: 0 });
			expect(JSON.parse(job.quote)).toMatchObject({ status: "maximum", perRequest: flareReserve });
		} finally {
			await db.close();
		}
	} finally {
		await studio.stop();
	}
});

test("a MiniMax edit with a local file quotes all its references without upload consent", async ({
	page,
}) => {
	test.setTimeout(120_000);
	page.setDefaultTimeout(15_000);
	const studio = await pricedStudio(page, "cached");
	try {
		await page.goto(`${studio.origin}/image`);
		await page.getByLabel("Model", { exact: true }).selectOption("poyo:minimax-h3-image");
		await page.getByLabel("Operation", { exact: true }).selectOption("reference-image-edit");
		await page
			.getByRole("textbox", { name: "Prompt", exact: true })
			.fill("Put the lamp from <Picture 2> on the desk in <Picture 1>");
		for (const slot of [1, 2]) {
			await page
				.getByText("Use a URL", { exact: true })
				.nth(slot - 1)
				.press("Enter");
			const field = page.getByRole("textbox", {
				name: `HTTP or HTTPS URL for reference image ${slot}`,
			});
			await field.fill(`https://media.example.com/desk-${slot}.png`);
			await field.press("Enter");
		}
		const file = page.getByLabel("Reference image 3", { exact: true });
		await file.setInputFiles(await markedFile("png", 3));
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./);
		const review = page.getByRole("region", { name: "Review request", exact: true });
		// Offline, at 4K: the bundled tier plus three references at the bundled per-reference rate.
		await expect(
			review.getByText(`Estimated ${minimaxEdit} Poyo.ai credits per request`),
		).toBeVisible();
		await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
		await expect(
			review.getByText(`Estimated ${minimaxEdit} Poyo.ai credits per request`),
		).toBeVisible();
		await expect(review.locator("[data-studio-price]")).not.toContainText(/upload cost/i);
		await expect(review.locator("[data-studio-billed-tier]")).toHaveText(
			"Poyo.ai bills this size at the 4K tier.",
		);
		await expect(review.getByRole("checkbox", { name: /unknown cost/ })).toHaveCount(0);
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		await expect(queue).toHaveAccessibleDescription(/1 upload, then one potentially billable edit/);
		await review.getByLabel(d4Acknowledgement("both"), { exact: true }).check();
		await expect(queue).toBeEnabled();
		expect(studio.submitted).toEqual([]);
	} finally {
		await studio.stop();
	}
});

test("a priced URL-only edit queues one POST without unknown-price consent and stores its estimate", async ({
	page,
}) => {
	test.setTimeout(120_000);
	page.setDefaultTimeout(15_000);
	const perRequest = bundled.rates["nano-banana-2-edit:reference-image-edit"].credits;
	const studio = await pricedStudio(page, "cached");
	try {
		await page.goto(`${studio.origin}/image`);
		await page.getByLabel("Model", { exact: true }).selectOption("poyo:nano-banana-2-edit");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("Put a lamp on the desk");
		await page.getByText("Use a URL", { exact: true }).first().press("Enter");
		const field = page.getByRole("textbox", { name: "HTTP or HTTPS URL for reference image 1" });
		await field.fill("https://media.example.com/desk-1.png");
		await field.press("Enter");
		const review = page.getByRole("region", { name: "Review request", exact: true });
		await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
		await expect(
			review.getByText(`Estimated ${perRequest} Poyo.ai credits per request`),
		).toBeVisible();
		// The server's Review has loaded once it dates its rates.
		await expect(review.getByText(/^Rates dated/)).toBeVisible();
		// A known price on an open-absent row needs no checkbox at all, and Queue is ready.
		await expect(review.getByRole("checkbox")).toHaveCount(0);
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		await expect(queue).toBeEnabled();
		await queue.press("Enter");
		await viewQueuedJob(page);
		await expect.poll(() => studio.submitted.length).toBe(1);
		expect(studio.submitted[0]).toMatchObject({
			input: { image_urls: ["https://media.example.com/desk-1.png"] },
		});
		await studio.stopServer();
		const db = await openInstallation(studio.directory);
		try {
			const [job] = await imageJobStore(db).list();
			expect(job).toMatchObject({ model: "nano-banana-2-edit", accepted_unknown: 0 });
			expect(JSON.parse(job.quote)).toMatchObject({ status: "known", perRequest });
		} finally {
			await db.close();
		}
	} finally {
		await studio.stop();
	}
});
