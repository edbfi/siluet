import { chmod, cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { d4Acknowledgement } from "../../src/lib/shared/media-catalog/filtering";
import { writeBundledPricing } from "../fixtures/derived-pricing";
import { localWebp } from "../fixtures/local-webp";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { task } from "../fixtures/poyo-video";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { referenceEditFixtures } from "../fixtures/reference-edit";
import { writeTextFrameClip } from "../fixtures/video/text-frame-mp4";
import { expectMarkersRefused, storage } from "./archive-storage";
import { children } from "./browser-memory";
import { startStudio } from "./built-studio";
import { verifiedH3 } from "./h3-library";
import { fileIdentity } from "./mixed-gallery";
import { claimOwner, connectProvider, ownerRequest, signInOwner } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { exportUnchecked, oversized } from "./seedream-library";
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
			expect(marker.slice(0, -36)).toBe(`s16 ${stamp}\n`);
			const own = await storage(archive);
			const altered = marker.replace(/^s16 ./, marker[4] === "0" ? "s16 1" : "s16 0");
			const ordinary = await storage(process.cwd());
			const v16 = `v16\n${marker.slice(-36)}`;
			await expectMarkersRefused(
				directory,
				[
					[marker, ordinary],
					[altered, own],
					[marker.replace(/^s16 /, "s15 "), own],
					[
						marker
							.replace(/^s16 /, "q16 ")
							.replace("seedance-pro-candidate", "pair-poll-candidate"),
						own,
					],
					[`s16\n${marker.slice(-36)}`, own],
					[`p16\n${marker.slice(-36)}`, own],
					[v16, own],
				],
				[v16, ordinary],
			);
			// The pair archive opens only its own directories, so give it a copy in one.
			const home = await createOwnerDirectory("siluet-pair-");
			try {
				const copy = join(home, "studio");
				await cp(directory, copy, { recursive: true });
				await chmod(copy, 0o700);
				const other = await storage(pair);
				await expectMarkersRefused(copy, [[marker, other]], [`p16\n${marker.slice(-36)}`, other]);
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
type Studio = Awaited<ReturnType<typeof startStudio>>;

async function signUp(page: Page, studio: Studio) {
	const password = crypto.randomUUID();
	await claimOwner(page, studio, password);
	await connectProvider(page, studio.origin.origin, "poyo", providerFixtureKeys.poyo);
	return password;
}

async function reviewTrial(page: Page, origin: string) {
	await page.goto(`${origin}/video`);
	await page
		.getByLabel("Video model and provider")
		.selectOption({ label: "seedance-1.0-pro · MP4" });
	await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
	await page.getByRole("button", { name: "Review request" }).click();
	const review = page.getByRole("region", { name: "Review", exact: true });
	await expect(review).toContainText("1080p");
	for (const box of await review.getByRole("checkbox").all()) await box.check();
	return page.getByRole("button", { name: "Queue 1 request" });
}

async function openQueued(page: Page) {
	await viewQueuedJob(page);
	const { pathname } = new URL(page.url());
	const id = pathname.split("/").at(-1) ?? "";
	return { id, pathname, job: page.locator(`#job-${id}`) };
}

/** Poyo.ai with one task. Each check takes the next reply, and the last one repeats. */
function trialProvider(clip?: string) {
	const control = {
		replies: ["running"],
		balance: async () => {},
	};
	const bodies: unknown[] = [];
	const provider = startProviderFixtures(async (request, path) => {
		if (path === "/poyo/balance") await control.balance();
		if (path === "/poyo/submit") {
			bodies.push(await request.json());
			return Response.json({ code: 200, data: { task_id: task } });
		}
		if (path === `/poyo/status/${task}`) {
			const [status] = control.replies.length > 1 ? control.replies.splice(0, 1) : control.replies;
			if (status === "500") return new Response(null, { status: 500 });
			const file_url = "https://93.184.216.34/result/video?signature=derived-private";
			const files = status === "finished" && [{ file_type: "video", file_url }];
			return Response.json({
				code: 200,
				data: { task_id: task, status, credits_amount: 43, ...(files && { files }) },
			});
		}
		return path === "/media/video" && clip ? new Response(Bun.file(clip)) : null;
	});
	const seen = (path: string) => provider.requests.filter((sent) => sent.path === path).length;
	return { ...provider, control, bodies, seen, checks: () => seen(`/poyo/status/${task}`) };
}

const reviewed = {
	model: "seedance-1.0-pro",
	input: { prompt, duration: 5, resolution: "1080p", enable_safety_checker: false },
};
const poyo = (method: string, path: string) => ({ path, method, key: providerFixtureKeys.poyo });
/** The whole provider log for one saved trial. */
const oneTrial = (checks: number) => [
	poyo("GET", "/poyo/balance"),
	poyo("GET", "/poyo/balance"),
	poyo("POST", "/poyo/submit"),
	...Array.from({ length: checks }, () => poyo("GET", `/poyo/status/${task}`)),
	{ path: "/media/video", method: "GET", key: null },
];

/** Remove the key, take the provider away and start again on the same files. */
async function goOffline(
	page: Page,
	provider: ReturnType<typeof trialProvider>,
	studio: Studio,
	start: () => Promise<Studio>,
	password: string,
) {
	const origin = studio.origin.origin;
	const removed = await ownerRequest(page).post(`${origin}/settings/providers/poyo?/remove`, {
		headers: { origin, accept: "text/html" },
		form: { provider: "poyo" },
	});
	expect(removed.ok()).toBe(true);
	await page.goto("about:blank");
	await studio.stop();
	await provider.stop();
	const next = await start();
	await signInOwner(page, next.origin.origin, password);
	ownerRequest(page).reset();
	return next;
}

const mib = 1024 * 1024;
async function withClip(
	bytes: number,
	run: (path: string, identity: Awaited<ReturnType<typeof fileIdentity>>) => Promise<void>,
) {
	const folder = await createOwnerDirectory("siluet-pro-clip-");
	const path = join(folder, "clip.mp4");
	try {
		const shape = { width: 1920, height: 1088, seconds: 10, fps: 24 } as const;
		await writeTextFrameClip(path, shape, { interleave: true, bytes });
		await run(path, await fileIdentity(path));
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
}

test("a trial goes from the composer to a saved file that plays offline", async ({ page }) => {
	test.setTimeout(120_000);
	await withClip(5 * mib, async (clip, source) => {
		const provider = trialProvider(clip);
		await withStudio(page, provider, async ({ directory, start }) => {
			provider.control.replies = ["not_started"];
			let studio = await start();
			try {
				const password = await signUp(page, studio);
				await (await reviewTrial(page, studio.origin.origin)).click();
				const { id, pathname, job } = await openQueued(page);
				await expect(job).toContainText("Waiting");
				await expect(job).not.toContainText("Refresh");
				expect(provider.bodies).toEqual([reviewed]);
				// Only now may the trial move on, however long this page took to open.
				provider.control.replies = ["running", "500", "running"];
				const waited = provider.checks();
				await expect(job).toContainText("Running", { timeout: 20_000 });
				await expect.poll(provider.checks, { timeout: 40_000 }).toBeGreaterThan(waited + 2);
				await expect(job).not.toContainText("Refresh");

				await page.goto("about:blank");
				await studio.stop();
				const before = provider.checks();
				studio = await start();
				// Checks go on without anyone opening the studio.
				await expect.poll(provider.checks, { timeout: 20_000 }).toBeGreaterThan(before);
				await signInOwner(page, studio.origin.origin, password);
				await page.goto(studio.origin.origin + pathname);
				await expect(job).toContainText("Running");
				provider.control.replies = ["finished"];
				await expect(page.getByRole("link", { name: "Open saved video" })).toBeVisible({
					timeout: 30_000,
				});
				await expect(job.getByRole("button", { name: "Refresh status" })).toBeVisible();
				const checks = provider.checks();
				await page.waitForTimeout(6000);
				const log = provider.requests.filter(({ path }) => !path.startsWith("/dns/"));
				expect(log).toEqual(oneTrial(checks));

				studio = await goOffline(page, provider, studio, start, password);
				const bytes = await readFile(clip);
				const viewed = await verifiedH3(page, studio.origin.origin, directory, id, {
					identity: () => source,
					first: bytes.subarray(0, 32),
					last: bytes.subarray(-32),
				});
				expect(viewed).toBe("frame presented");
			} finally {
				await page.goto("about:blank");
				await studio.stop();
			}
		});
	});
});

test("a trial too large to preview keeps its original for a warned export", async ({ page }) => {
	test.setTimeout(120_000);
	await withClip(65 * mib, async (clip, source) => {
		const provider = trialProvider(clip);
		await withStudio(page, provider, async ({ directory, start }) => {
			provider.control.replies = ["finished"];
			let studio = await start();
			try {
				const password = await signUp(page, studio);
				await (await reviewTrial(page, studio.origin.origin)).click();
				const { id, job } = await openQueued(page);
				await expect(job).toContainText(oversized, { timeout: 40_000 });
				expect(provider.requests.filter(({ path }) => !path.startsWith("/dns/"))).toEqual(
					oneTrial(1),
				);
				studio = await goOffline(page, provider, studio, start, password);
				await exportUnchecked(page, studio.origin.origin, directory, id, source);
			} finally {
				await page.goto("about:blank");
				await studio.stop();
			}
		});
	});
});

test("a trial being sent and one being checked stop when fetch is replaced", async ({ page }) => {
	test.skip(process.platform !== "linux", "Finding the server process needs /proc");
	test.setTimeout(60_000);
	const provider = trialProvider();
	await withStudio(page, provider, async ({ start }) => {
		const studio = await start({
			BUN_OPTIONS: `--preload ./tests/fixtures/replace-fetch.ts ${provider.env.BUN_OPTIONS}`,
		});
		const origin = studio.origin.origin;
		const release = Promise.withResolvers<void>();
		try {
			await signUp(page, studio);
			await (await reviewTrial(page, origin)).click();
			const sent = await openQueued(page);
			await expect.poll(provider.checks, { timeout: 15_000 }).toBeGreaterThan(0);

			// The second trial has read its opening balance when the transport changes.
			provider.control.balance = () => release.promise;
			await (await reviewTrial(page, origin)).click();
			await expect.poll(() => provider.seen("/poyo/balance"), { timeout: 15_000 }).toBe(3);
			const servers = studio.launcherPid ? await children(studio.launcherPid) : [];
			expect(servers).toHaveLength(1);
			process.kill(servers[0], "SIGUSR2");
			await expect.poll(() => provider.seen("/replacement/ready"), { timeout: 15_000 }).toBe(1);
			const before = provider.requests.length;
			release.resolve();
			const refused = await openQueued(page);
			await expect(refused.job).toContainText("Not submitted");
			// A check sent just before the swap may still have arrived after it.
			const checks = provider.checks();

			// The first trial's next checks were due within five seconds.
			await page.waitForTimeout(6000);
			await page.goto(origin + sent.pathname);
			await expect(sent.job).toContainText("Running");
			expect(provider.bodies).toEqual([reviewed]);
			expect(provider.checks()).toBe(checks);
			const others = provider.requests
				.slice(before)
				.filter(({ path }) => path !== `/poyo/status/${task}`);
			expect(others).toEqual([]);
		} finally {
			release.resolve();
			await page.goto("about:blank");
			await studio.stop();
		}
	});
});
