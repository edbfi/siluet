import { chmod, cp, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { d4Acknowledgement } from "../../src/lib/shared/media-catalog/filtering";
import { writeBundledPricing } from "../fixtures/derived-pricing";
import { localWebp } from "../fixtures/local-webp";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys } from "../fixtures/provider-connections";
import { referenceEditFixtures } from "../fixtures/reference-edit";
import { expectMarkersRefused, storage } from "./archive-storage";
import { children } from "./browser-memory";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";
import { pairBuild, proBuild } from "./wide-qualification";

test.skip(!process.env.SILUET_SEEDANCE_PRO_CANDIDATE, "Guarded Seedance Pro archive only");
test.skip(({ browserName }) => browserName !== "chromium", "Independent of playback");

const stampOf = async (build: string) =>
	(await import(join(build, "src/lib/server/services/queue/contracts/shared-video-binding.ts")))
		.activeSeedanceStamp;

async function withStudio(
	page: Page,
	run: (context: {
		archive: string;
		directory: string;
		provider: ReturnType<typeof referenceEditFixtures>;
		start: (env?: Record<string, string>, cwd?: string) => ReturnType<typeof startStudio>;
	}) => Promise<void>,
) {
	page.setDefaultTimeout(15_000);
	const archive = await proBuild();
	const home = await createOwnerDirectory("siluet-seedance-");
	const directory = join(home, "studio");
	const cache = join(home, "cache");
	const provider = referenceEditFixtures("poyo");
	try {
		await mkdir(directory, { mode: 0o700 });
		await writeBundledPricing(cache);
		await run({
			archive,
			directory,
			provider,
			// The preload path is relative, so the working directory selects the binding.
			start: (env = {}, cwd = archive) =>
				startStudio(
					directory,
					"0",
					false,
					{
						...provider.env,
						XDG_CACHE_HOME: cache,
						// Nothing listens here, so a request that used a configured proxy would fail.
						HTTP_PROXY: "http://127.0.0.1:1",
						NO_PROXY: "",
						no_proxy: "",
						...env,
					},
					archive,
					cwd,
				),
		});
	} finally {
		await provider.stop();
		await rm(home, { recursive: true, force: true });
	}
}

test("the Pro archive requires its own preload, stamp and marker", async ({ page }) => {
	test.skip(
		!process.env.SILUET_WIDE_CANDIDATE || !process.env.SILUET_PAIR_CANDIDATE,
		"Also needs the guarded HappyWan builds",
	);
	const { pair } = await pairBuild();
	await withStudio(page, async ({ archive, directory, provider, start }) => {
		const stamp = await readFile(join(archive, "wide-source"), "utf8");
		expect(await stampOf(archive)).toBe(stamp);
		for (const build of [pair, process.cwd()]) expect(await stampOf(build)).toBeNull();

		for (const refused of [() => start({ BUN_OPTIONS: "" }), () => start({}, process.cwd())]) {
			await expect(refused()).rejects.toThrow("Studio stopped before it was ready");
			expect(await readdir(directory)).toEqual([]);
		}
		const studio = await start();
		try {
			await claimOwner(page, studio, crypto.randomUUID());
			await page.goto("about:blank");
		} finally {
			await studio.stop();
		}
		const marker = await readFile(join(directory, "installation.id"), "utf8");
		expect(marker.slice(0, -36)).toBe(`s15 ${stamp}\n`);
		const own = await storage(archive);
		const altered = marker.replace(/^s15 ./, marker[4] === "0" ? "s15 1" : "s15 0");
		await expectMarkersRefused(directory, [
			[marker, await storage(process.cwd())],
			[altered, own],
			[`p15\n${marker.slice(-36)}`, own],
			[`v15\n${marker.slice(-36)}`, own],
		]);
		// The pair archive opens only its own directories, so give it a copy in one.
		const home = await createOwnerDirectory("siluet-pair-");
		try {
			const copy = join(home, "studio");
			await cp(directory, copy, { recursive: true });
			await chmod(copy, 0o700);
			const other = await storage(pair);
			await expectMarkersRefused(copy, [[marker, other]], [`p15\n${marker.slice(-36)}`, other]);
		} finally {
			await rm(home, { recursive: true, force: true });
		}
		const reopened = await own.openInstallation(directory, "recovery");
		expect(reopened.id).toBe(marker.slice(-36));
		await reopened.close();
		expect(provider.requests).toEqual([]);
	});
});

async function queueFileEdit(page: Page, origin: string) {
	await page.goto(`${origin}/image`);
	await page.getByLabel("Model", { exact: true }).selectOption("poyo:bria-rmbg-3.0");
	const { name, mimeType, buffer } = await localWebp(true);
	const file = page.getByLabel("Reference image 1", { exact: true });
	await file.setInputFiles({ name, mimeType, buffer });
	await expect(file).toHaveAccessibleDescription(/Cleaned copy ready/);
	const review = page.getByRole("region", { name: "Review request", exact: true });
	await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
	await review.getByLabel(d4Acknowledgement("both"), { exact: true }).check();
	const consent = review.getByRole("checkbox", {
		name: "I accept the unknown cost of this request.",
	});
	if (await consent.count()) await consent.check();
	await review.getByRole("button", { name: "Queue 1 request" }).press("Enter");
	await viewQueuedJob(page);
}

test("uploads, ToAPIs Connect and its model list stop when fetch is replaced", async ({ page }) => {
	test.skip(process.platform !== "linux", "Finding the server process needs /proc");
	test.setTimeout(60_000);
	await withStudio(page, async ({ provider, start }) => {
		const studio = await start({
			BUN_OPTIONS: `--preload ./tests/fixtures/replace-fetch.ts ${provider.env.BUN_OPTIONS}`,
		});
		const origin = studio.origin.origin;
		const listModels = async () => {
			const response = await ownerRequest(page).post(`${origin}/providers/inventory`, {
				headers: { origin },
				data: { scope: "video" },
			});
			return (await response.json()).ok;
		};
		const seen = (path: string) => provider.requests.filter((sent) => sent.path === path).length;
		try {
			await claimOwner(page, studio, crypto.randomUUID());
			await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
			await connectProvider(page, origin, "toapis", providerFixtureKeys.toapis);
			expect(await listModels()).toBe(true);
			await queueFileEdit(page, origin);
			await expect.poll(() => provider.submissions.length, { timeout: 15_000 }).toBe(1);
			for (const path of ["/poyo/upload", "/poyo/submit", "/toapis/models"])
				expect(seen(path)).toBe(1);
			expect(seen("/toapis/video-models")).toBe(1);

			const servers = studio.launcherPid ? await children(studio.launcherPid) : [];
			expect(servers).toHaveLength(1);
			process.kill(servers[0], "SIGUSR2");
			await expect.poll(() => seen("/replacement/ready"), { timeout: 15_000 }).toBe(1);
			const before = provider.requests.length;
			const lookups = seen("/dns/api.poyo.ai");

			expect(await listModels()).toBe(false);
			await page.goto(`${origin}/settings/providers/toapis`);
			const connect = await ownerRequest(page).post(
				`${origin}/settings/providers/toapis?/connect`,
				{
					headers: { origin, "x-sveltekit-action": "true" },
					form: {
						provider: "toapis",
						key: providerFixtureKeys.toapis,
						origin: "https://api.toapis.com",
						revision: await page.locator("input[name=revision]").inputValue(),
					},
				},
			);
			expect(await connect.json()).toMatchObject({ type: "failure", status: 503 });
			await queueFileEdit(page, origin);
			// A second lookup shows that the first upload attempt ended and its retry began.
			await expect
				.poll(() => seen("/dns/api.poyo.ai"), { timeout: 15_000 })
				.toBeGreaterThan(lookups + 1);
			// Name lookups are recorded, but nothing reached the fixture or the replacement.
			const sent = provider.requests.slice(before).filter(({ path }) => !path.startsWith("/dns/"));
			expect(sent).toEqual([]);
		} finally {
			await page.goto("about:blank");
			await studio.stop();
		}
	});
});

test("Queue still withholds a Pro trial", async ({ page }) => {
	await withStudio(page, async ({ provider, start }) => {
		const studio = await start();
		const origin = studio.origin.origin;
		try {
			await claimOwner(page, studio, crypto.randomUUID());
			await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
			await page.goto(`${origin}/video`);
			await page
				.getByLabel("Video model and provider")
				.selectOption({ label: "seedance-1.0-pro · MP4" });
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("Grass in the wind");
			await page.getByRole("button", { name: "Review request" }).click();
			const review = page.getByRole("region", { name: "Review", exact: true });
			await expect(review).toContainText("1080p");
			for (const box of await review.getByRole("checkbox").all()) await box.check();
			await page.getByRole("button", { name: "Queue 1 request" }).click();
			await viewQueuedJob(page);
			await expect(page.locator("[id^=job-]").first()).toContainText("Not submitted");
			expect(provider.requests).toEqual([
				{ path: "/poyo/balance", method: "GET", key: providerFixtureKeys.poyo },
			]);
		} finally {
			await page.goto("about:blank");
			await studio.stop();
		}
	});
});
