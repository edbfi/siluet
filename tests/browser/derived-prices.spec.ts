// Derived Poyo.ai rows quote the bundled published prices in the built app (G7b), from the pair
// embedded in the build and from the bundled pair reconfirmed now. A priced video queues without
// unknown-price consent; a refreshed feed without its basis leaves Review asking for it.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import bundled from "../../pricing/v2/poyo.json";
import { imageJobStore } from "../../src/lib/server/db/image-job-store";
import { openInstallation } from "../../src/lib/server/db/installation";
import { creditUnits, formatCredits } from "../../src/lib/shared/pricing/decimal";
import { writeBundledPricing } from "../fixtures/derived-pricing";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { claimOwner, ownerRequest } from "./owner-session";
import { test } from "./studio-test";

const task = "poyo_priced_video_1";
/** Credits as Review prints them: a bundled rate times its billed seconds. */
const credits = (rate: string, seconds = 1) => formatCredits(creditUnits(rate) * BigInt(seconds));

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
	const connected = await ownerRequest(page).post(`${origin}/settings/providers?/connect`, {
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
		// The composer starts on 720p, one request.
		const perRequest = credits(bundled.rates["veo3.1-fast"].table["720p"]);
		await chooseVideo(page, studio.origin, "veo3.1-fast");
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
		await expect(page).toHaveURL(/\/jobs#job-/);
		await expect.poll(() => studio.submitted.length).toBe(1);
		await studio.stopServer();
		const db = await openInstallation(studio.directory);
		try {
			const [job] = await imageJobStore(db).list();
			expect(job).toMatchObject({ model: "veo3.1-fast", accepted_unknown: 0 });
			expect(JSON.parse(job.quote)).toMatchObject({ status: "known", perRequest });
		} finally {
			await db.close();
		}
		expect(studio.submitted).toHaveLength(1);
	} finally {
		await studio.stop();
	}
});

test("Seedance 2 at 480p for 5 s and Recraft V4.1 quote from the bundle as shipped", async ({
	page,
}) => {
	test.setTimeout(90_000);
	const studio = await pricedStudio(page, "shipped");
	try {
		await chooseVideo(page, studio.origin, "seedance-2");
		await page.getByRole("combobox", { name: "Duration (seconds)" }).selectOption("5");
		const review = page.getByRole("region", { name: "Review", exact: true });
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		const seedance = credits(bundled.rates["seedance-2"].table["480p"], 5);
		await expect(
			review.getByText(`Estimated ${seedance} Poyo.ai credits`, { exact: false }),
		).toBeVisible();

		await page.goto(`${studio.origin}/image`);
		await page.getByLabel("Model", { exact: true }).selectOption("recraft-v4.1");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("A lighthouse at dusk");
		const imageReview = page.getByRole("region", { name: "Review request" });
		await imageReview.getByRole("button", { name: "Review request" }).click();
		const recraft = bundled.rates["recraft-v4.1"].credits;
		await expect(
			imageReview.getByText(`Estimated ${recraft} Poyo.ai credits per request`),
		).toBeVisible();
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
		await chooseVideo(page, studio.origin, "veo3.1-fast");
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
