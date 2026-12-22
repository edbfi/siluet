import { chmod, cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import { d4Acknowledgement } from "../../src/lib/shared/media-catalog/filtering";
import { writeBundledPricing } from "../fixtures/derived-pricing";
import { localWebp } from "../fixtures/local-webp";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { task } from "../fixtures/poyo-video";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { referenceEditFixtures } from "../fixtures/reference-edit";
import { h3MaxShape } from "../fixtures/video/real-clips";
import { expectMarkersRefused, storage } from "./archive-storage";
import { children } from "./browser-memory";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest, signInOwner } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";
import { pairBuild, proBuild } from "./wide-qualification";

test.skip(!process.env.SILUET_SEEDANCE_PRO_CANDIDATE, "Guarded Seedance Pro archive only");
test.skip(({ browserName }) => browserName !== "chromium", "Independent of playback");

const stampOf = async (build: string) =>
	(await import(join(build, "src/lib/server/services/queue/contracts/shared-video-binding.ts")))
		.activeSeedanceStamp;

async function withStudio<Provider extends ReturnType<typeof startProviderFixtures>>(
	page: Page,
	provider: Provider,
	run: (context: {
		archive: string;
		directory: string;
		provider: Provider;
		start: (
			env?: Record<string, string>,
			cwd?: string,
			build?: string,
		) => ReturnType<typeof startStudio>;
	}) => Promise<void>,
) {
	page.setDefaultTimeout(15_000);
	const archive = await proBuild();
	const home = await createOwnerDirectory("siluet-seedance-");
	const directory = join(home, "studio");
	const cache = join(home, "cache");
	try {
		await mkdir(directory, { mode: 0o700 });
		await writeBundledPricing(cache);
		await run({
			archive,
			directory,
			provider,
			// The preload path is relative, so the working directory selects the binding.
			start: (env = {}, cwd = archive, build = archive) =>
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
					build,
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
	await withStudio(
		page,
		startProviderFixtures(),
		async ({ archive, directory, provider, start }) => {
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
			const ordinary = await storage(process.cwd());
			const v15 = `v15\n${marker.slice(-36)}`;
			await expectMarkersRefused(
				directory,
				[
					[marker, ordinary],
					[altered, own],
					[`p15\n${marker.slice(-36)}`, own],
					[v15, own],
				],
				[v15, ordinary],
			);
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
		},
	);
});

test("the Pro archive never starts with another stamp", async ({ page }) => {
	await withStudio(page, startProviderFixtures(), async ({ archive, directory, start }) => {
		const stamp = await readFile(join(archive, "wide-source"), "utf8");
		const other = `${stamp[0] === "0" ? "1" : "0"}${stamp.slice(1)}`;
		async function changeStamp(path: string) {
			const source = await readFile(path, "utf8");
			expect(source.split(stamp)).toHaveLength(2);
			await writeFile(path, source.replace(stamp, other));
		}
		async function refuses(cwd: string, build: string) {
			await expect(start({}, cwd, build)).rejects.toThrow("Studio stopped before it was ready");
			expect(await readdir(directory)).toEqual([]);
		}
		const home = await createOwnerDirectory("siluet-stamp-");
		try {
			// Another preload stamp, chosen by the working directory.
			const cwd = join(home, "preload");
			const fixtures = join(cwd, "tests/fixtures");
			await mkdir(fixtures, { recursive: true });
			for (const name of ["provider-fetch.ts", "pinned-post.ts"])
				await cp(join(archive, "tests/fixtures", name), join(fixtures, name));
			await changeStamp(join(fixtures, "provider-fetch.ts"));
			await refuses(cwd, archive);

			// Another stamp compiled into the build.
			const build = join(home, "build");
			await cp(archive, build, { recursive: true, verbatimSymlinks: true });
			const server = join(build, "build/server");
			const compiled = [];
			for (const name of await readdir(server, { recursive: true }))
				if (
					name.endsWith(".js") &&
					/activeSeedanceStamp ?= ?"/.test(await readFile(join(server, name), "utf8"))
				)
					compiled.push(join(server, name));
			expect(compiled).toHaveLength(1);
			await changeStamp(compiled[0]);
			await refuses(archive, build);

			// Both copies start once their stamp is right again.
			for (const path of [join(fixtures, "provider-fetch.ts"), compiled[0]])
				await writeFile(path, (await readFile(path, "utf8")).replace(other, stamp));
			await (await start({}, cwd, build)).stop();
		} finally {
			await rm(home, { recursive: true, force: true });
		}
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
	await withStudio(page, referenceEditFixtures("poyo"), async ({ provider, start }) => {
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

const prompt = "Grass in the wind";
async function queueTrial(page: Page, studio: Awaited<ReturnType<typeof startStudio>>) {
	const origin = studio.origin.origin;
	const password = crypto.randomUUID();
	await claimOwner(page, studio, password);
	await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
	await page.goto(`${origin}/video`);
	await page
		.getByLabel("Video model and provider")
		.selectOption({ label: "seedance-1.0-pro · MP4" });
	await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
	await page.getByRole("button", { name: "Review request" }).click();
	const review = page.getByRole("region", { name: "Review", exact: true });
	await expect(review).toContainText("1080p");
	for (const box of await review.getByRole("checkbox").all()) await box.check();
	await page.getByRole("button", { name: "Queue 1 request" }).click();
	await viewQueuedJob(page);
	await expect(page.locator("[id^=job-]").first()).toContainText("Not submitted");
	const { pathname } = new URL(page.url());
	return { password, pathname, id: pathname.split("/").at(-1) ?? "" };
}

const connected = [{ path: "/poyo/balance", method: "GET", key: providerFixtureKeys.poyo }];

test("Queue still withholds a Pro trial, also after a restart", async ({ page }) => {
	await withStudio(page, startProviderFixtures(), async ({ provider, start }) => {
		let studio = await start();
		try {
			const { password, pathname } = await queueTrial(page, studio);
			await page.goto("about:blank");
			await studio.stop();
			studio = await start();
			await signInOwner(page, studio.origin.origin, password);
			await page.goto(studio.origin.origin + pathname);
			await expect(page.locator("[id^=job-]").first()).toContainText("Not submitted");
			expect(provider.requests).toEqual(connected);
		} finally {
			await page.goto("about:blank");
			await studio.stop();
		}
	});
});

/** Queue sends nothing yet, so record this trial's send with the archive's own Jobs code. */
async function acceptTrial(archive: string, directory: string, id: string) {
	const load = (path: string) => import(join(archive, "src/lib/server", path));
	const { createJobTracking }: typeof import("../../src/lib/server/services/jobs/tracking") =
		await load("services/jobs/tracking.ts");
	const { providerStore }: typeof import("../../src/lib/server/db/provider-store") =
		await load("db/provider-store.ts");
	const { reviewSignerIn }: typeof import("../../src/lib/server/db/review-signature") =
		await load("db/review-signature.ts");
	const {
		sharedDispatchProof,
	}: typeof import("../../src/lib/server/services/queue/contracts/shared-video-claim") = await load(
		"services/queue/contracts/shared-video-claim.ts",
	);
	const installation = await (await storage(archive)).openInstallation(directory);
	const key = providerFixtureKeys.poyo;
	const target = {
		provider: "poyo" as const,
		body: {
			model: "seedance-1.0-pro",
			input: { prompt, duration: 5, resolution: "1080p", enable_safety_checker: false },
		},
	};
	const sent: string[] = [];
	const jobs = createJobTracking(installation, providerStore(installation), {
		scheduleRead: () => () => {},
		offlinePro: {
			enabled: () => true,
			request: (invoke, allowed) =>
				allowed()
					? {
							reply: invoke(async (url) => {
								sent.push(new URL(url).pathname);
								return Response.json({ code: 200, data: { credits_amount: 5, task_id: task } });
							}),
						}
					: null,
		},
	});
	try {
		const row = await installation.use(async (db) => {
			await db.run(sql`DELETE FROM draft_member WHERE job_id=${id}`);
			return db.get<{ contract: string }>(sql`UPDATE image_job SET state='submitting',skipped=NULL,
				submission_recorded_at=NULL,dispatch_started_at=NULL,wallet_open=0 WHERE id=${id} RETURNING contract`);
		});
		const sign = await installation.use(reviewSignerIn);
		const { seal } = JSON.parse(row?.contract ?? "{}");
		await jobs.dispatchVideo(id, key, target, sharedDispatchProof(sign, id, seal, key, target));
		expect(sent).toEqual(["/api/user/balance", "/api/generate/submit"]);
	} finally {
		await jobs.close();
		await installation.close();
	}
}

test("the archive checks a sent trial by itself and saves it", async ({ page }) => {
	test.setTimeout(60_000);
	let state = "running";
	const provider = startProviderFixtures((_request, path) => {
		if (path === `/poyo/status/${task}`)
			return Response.json({
				code: 200,
				data: {
					task_id: task,
					status: state,
					credits_amount: 43,
					...(state === "finished" && {
						files: [
							{
								file_type: "video",
								file_url: "https://93.184.216.34/result/video?signature=derived-private",
							},
						],
					}),
				},
			});
		return path === "/media/video" ? new Response(h3MaxShape()) : null;
	});
	await withStudio(page, provider, async ({ archive, directory, start }) => {
		let studio = await start();
		try {
			const { id, password, pathname } = await queueTrial(page, studio);
			await page.goto("about:blank");
			await studio.stop();
			await acceptTrial(archive, directory, id);
			studio = await start();
			const checks = () => provider.requests.filter(({ path }) => path.startsWith("/poyo/status/"));
			// Checks start without anyone opening the studio.
			await expect.poll(() => checks().length, { timeout: 10_000 }).toBeGreaterThan(0);
			await signInOwner(page, studio.origin.origin, password);
			await page.goto(studio.origin.origin + pathname);
			const job = page.locator(`#job-${id}`);
			await expect(job).toContainText("Running");
			await expect(job).not.toContainText("Refresh");
			state = "finished";
			await expect(page.getByRole("link", { name: "Open saved video" })).toBeVisible({
				timeout: 15_000,
			});
			await expect(job.getByRole("button", { name: "Refresh status" })).toBeVisible();
			const count = checks().length;
			await page.waitForTimeout(6000);
			expect(checks()).toHaveLength(count);
			expect(provider.requests.filter(({ path }) => !path.startsWith("/dns/"))).toEqual([
				...connected,
				...checks(),
				{ path: "/media/video", method: "GET", key: null },
			]);
		} finally {
			await page.goto("about:blank");
			await studio.stop();
		}
	});
});
