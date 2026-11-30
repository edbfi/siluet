// Derived Poyo.ai rows quote Poyo.ai's published prices in the built app (G7b), from a cached feed
// and price basis pair as a refresh leaves it after the first publish. A priced video queues
// without unknown-price consent; without the basis, Review asks for it.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { imageJobStore } from "../../src/lib/server/db/image-job-store";
import { openInstallation } from "../../src/lib/server/db/installation";
import { writeDerivedPricing } from "../fixtures/derived-pricing";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { claimOwner, ownerRequest } from "./owner-session";
import { test } from "./studio-test";

const task = "poyo_priced_video_1";

/** A studio on offline Poyo.ai fixtures, signed in, with the cached pricing written first. */
async function pricedStudio(page: Page, basis: boolean) {
	const directory = await createOwnerDirectory();
	const cacheHome = await mkdtemp(join(tmpdir(), "siluet-derived-pricing-"));
	const written = await writeDerivedPricing(cacheHome, { basis });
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
		written,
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
	const studio = await pricedStudio(page, true);
	try {
		expect(studio.written.added).toBeGreaterThan(30);
		await chooseVideo(page, studio.origin, "veo3.1-fast");
		const review = page.getByRole("region", { name: "Review", exact: true });
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		await expect(review.getByText("Estimated 36 Poyo.ai credits", { exact: false })).toBeVisible();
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
			expect(JSON.parse(job.quote)).toMatchObject({ status: "known", perRequest: "36" });
		} finally {
			await db.close();
		}
		expect(studio.submitted).toHaveLength(1);
	} finally {
		await studio.stop();
	}
});

test("Seedance 2 at 480p for 5 s and Recraft V4.1 show their published prices", async ({
	page,
}) => {
	test.setTimeout(90_000);
	const studio = await pricedStudio(page, true);
	try {
		await chooseVideo(page, studio.origin, "seedance-2");
		await page.getByRole("combobox", { name: "Duration (seconds)" }).selectOption("5");
		const review = page.getByRole("region", { name: "Review", exact: true });
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		await expect(review.getByText("Estimated 100 Poyo.ai credits", { exact: false })).toBeVisible();

		await page.goto(`${studio.origin}/image`);
		await page.getByLabel("Model", { exact: true }).selectOption("recraft-v4.1");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("A lighthouse at dusk");
		const imageReview = page.getByRole("region", { name: "Review request" });
		await imageReview.getByRole("button", { name: "Review request" }).click();
		await expect(imageReview.getByText("Estimated 7 Poyo.ai credits per request")).toBeVisible();
		expect(studio.submitted).toEqual([]);
	} finally {
		await studio.stop();
	}
});

test("without the price basis, a derived video's Review shows an unknown total and asks consent", async ({
	page,
}) => {
	test.setTimeout(90_000);
	const studio = await pricedStudio(page, false);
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
