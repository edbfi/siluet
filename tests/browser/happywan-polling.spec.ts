import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { startProviderFixtures } from "../fixtures/provider-connections";
import { fileIdentity, writeTextFrameClip } from "../fixtures/video/text-frame-mp4";
import { startStudio } from "./built-studio";
import { claimOwner, signInOwner } from "./owner-session";
import { composePair, key } from "./pair-composer";
import { test } from "./studio-test";
import { pollBuild } from "./wide-qualification";

test.skip(!process.env.SILUET_PAIR_POLL_CANDIDATE, "Guarded HappyWan polling archive only");

const task = { object: "generation.task", model: "happywan", id: "pair_poll" };
const shape = { width: 1920, height: 1080 };
const status = `GET /toapis/video-status/${task.id}`;

test("a pair is checked and saved after restarts without Refresh", async ({ page }) => {
	test.setTimeout(75_000);
	const archive = await pollBuild();
	const home = await createOwnerDirectory("siluet-pair-");
	const directory = join(home, "studio");
	const password = crypto.randomUUID();
	const video = join(home, "fixture.mp4");
	let image: Uint8Array<ArrayBuffer>;
	let reply: Record<string, unknown> | null = null;
	let calls: string[] = [];
	const media = Promise.withResolvers<void>();
	const provider = startProviderFixtures(async (request, path) => {
		calls.push(`${request.method} ${path}`);
		if (path === "/toapis/video-models")
			return Response.json({ success: true, object: "list", data: [{ id: task.model }] });
		if (path === "/toapis/video-submit") return Response.json({ ...task, status: "queued" });
		if (path.startsWith("/toapis/video-status/") && reply)
			return Response.json({ ...task, ...reply });
		if (path.startsWith("/media/")) await media.promise;
		if (path === "/media/video")
			return new Response(Bun.file(video), { headers: { "Content-Type": "video/mp4" } });
		if (path === "/media/image")
			return new Response(image, { headers: { "Content-Type": "image/jpeg" } });
		return null;
	}, 30);

	async function studio<T>(time: number, visit: (origin: string) => Promise<T>) {
		calls = [];
		const env = { ...provider.env, SILUET_TEST_PROVIDER_FIXED_TIME: String(time) };
		const server = await startStudio(directory, "0", false, env, archive, archive);
		try {
			if (time === start) await claimOwner(page, server, password);
			// An automatic check must not wait for the owner to open the studio.
			else if (reply) await expect.poll(() => calls[0], { timeout: 10_000 }).toBe(status);
			if (time !== start) await signInOwner(page, server.origin.origin, password);
			return await visit(server.origin.origin);
		} finally {
			await page.goto("about:blank");
			await server.stop();
		}
	}
	// Settings warns while a pair needs its key and refuses a change sent without the warning.
	async function refusesKeyChanges(origin: string, replacement: string) {
		for (const action of ["Remove key", "Replace key"]) {
			await page.goto(`${origin}/settings/providers/toapis`);
			const seen = page.locator('input[name="jobWarning"][value="seen"]');
			await expect(seen).toHaveCount(2);
			await expect(page.locator("#job-key-warning")).toContainText("Jobs still need this key.");
			await seen.evaluateAll((inputs) => {
				for (const input of inputs) input.remove();
			});
			if (action === "Replace key")
				await page.getByLabel("API key", { exact: true }).fill(replacement);
			const change = page.waitForResponse((r) => r.request().method() === "POST");
			await page.getByRole("button", { name: action, exact: true }).click();
			expect(await (await change).json()).toMatchObject({ type: "failure", status: 409 });
		}
	}
	async function stored() {
		const { openInstallation }: typeof import("../../src/lib/server/db/installation") =
			await import(join(archive, "src/lib/server/db/installation.ts"));
		const installation = await openInstallation(directory);
		try {
			return await installation.use(async (db) => {
				const [job, ...others] = await db.all<{ id: string; state: string; next_read_at: number }>(
					sql`SELECT id,state,next_read_at FROM image_job`,
				);
				expect(others).toEqual([]);
				const files = await db.all<{ revision: string }>(
					sql`SELECT revision FROM gallery_pair_member WHERE job_id=${job.id} ORDER BY position`,
				);
				return { ...job, revisions: files.map(({ revision }) => revision) };
			});
		} finally {
			await installation.close();
		}
	}

	const start = Date.now();
	try {
		await mkdir(directory, { mode: 0o700 });
		const clip = await writeTextFrameClip(
			video,
			{ ...shape, fps: 24, seconds: 5 },
			{ interleave: true },
		);
		image = Uint8Array.from(
			await sharp({ create: { ...shape, channels: 3, background: "#636451" } })
				.jpeg()
				.toBuffer(),
		);
		const digests = [clip.sha256, Bun.SHA256.hash(image, "hex")];
		const id = await studio(start, async (origin) => {
			const { reviewButton, button, total, save } = await composePair(page, origin);
			await reviewButton.click();
			await total.check();
			await save.check();
			const queued = page.waitForResponse("**/video/queue");
			await button.click();
			const { jobId } = await (await queued).json();
			await expect.poll(() => calls.at(-1)).toBe("POST /toapis/video-submit");
			await refusesKeyChanges(origin, "replacement-key");
			expect(calls.at(-1)).toBe("POST /toapis/video-submit");
			return jobId as string;
		});
		const state = page.locator(`#job-${id} [data-state]`);
		const files = page.getByRole("list", { name: "Original files" }).locator("legend");
		const labels = [
			"File 1 · Video · Original saved · Verified",
			"File 2 · Last frame · Original saved · Verified",
		];

		const submitted = await stored();
		expect(submitted).toMatchObject({ id, state: "waiting" });
		reply = { status: "queued" };
		await studio(submitted.next_read_at, async (origin) => {
			await page.goto(`${origin}/jobs/${id}`);
			await expect(state).toHaveAttribute("data-state", "waiting");
			await expect(page.locator(`#job-${id}`)).toContainText("Automatic status checks are on.");
			await expect(page.locator(`#job-${id}`)).not.toContainText(/manually|Tracking paused/);
			await page.goto(`${origin}/jobs`);
			await expect(page.locator("main")).toContainText("Open the job for status check details.");
			await expect(page.locator("main")).not.toContainText(/1 paused|Tracking paused/);
			// The runtime wires the same timer to the filters and Activity.
			await page.goto(`${origin}/jobs?filter=active`);
			await expect(page.locator(`#job-${id}`)).toBeVisible();
			await expect(page.locator("main")).toContainText("1 tracking");
			// Navigation discards an earlier page's reply, so read a poll made after it.
			const activity = await page.waitForResponse(`${origin}/activity`);
			expect((await activity.json()).items).toMatchObject([{ job: id, phase: "tracking" }]);
		});
		expect(calls).toEqual([status]);

		const queued = await stored();
		expect(queued.next_read_at).toBeGreaterThan(submitted.next_read_at);
		const query = `?task=${task.id}`;
		reply = {
			status: "completed",
			progress: 100,
			billing: { status: "settled", credits: "5", cost_usd: "0.025" },
			result: {
				type: "video",
				data: [
					{
						url: `https://93.184.216.34/result/video${query}`,
						last_frame_url: `https://93.184.216.34/result/image${query}`,
					},
				],
			},
		};
		await studio(queued.next_read_at, async (origin) => {
			// The pair is finished but both files still wait on their downloads. The same key
			// would get a new revision, so entering it again needs the warning too.
			await expect.poll(() => calls.length).toBe(3);
			await refusesKeyChanges(origin, key);
			media.resolve();
			await page.goto(`${origin}/jobs/${id}`);
			await expect(files).toHaveText(labels, { timeout: 20_000 });
			await page.goto(`${origin}/jobs?filter=saved`);
			await expect(page.locator(`#job-${id}`)).toBeVisible();
			await expect(page.locator("main")).toContainText("1 saved");
			await page.goto(`${origin}/settings/providers/toapis`);
			await expect(page.getByRole("button", { name: "Remove key" })).toBeVisible();
			await expect(page.locator("#job-key-warning")).toHaveCount(0);
		});
		expect(calls.toSorted()).toEqual(["GET /media/image", "GET /media/video", status]);
		const saved = await stored();
		expect(saved.state).toBe("completed");
		expect(
			await Promise.all(
				saved.revisions.map(
					async (revision) => (await fileIdentity(join(directory, `original-${revision}`))).sha256,
				),
			),
		).toEqual(digests);

		reply = null;
		await studio(queued.next_read_at + 600_001, async (origin) => {
			await page.goto(`${origin}/jobs/${id}`);
			await expect(files).toHaveText(labels);
		});
		expect(calls).toEqual([]);
		expect(await stored()).toEqual(saved);
	} finally {
		media.resolve();
		await provider.stop();
		await rm(home, { recursive: true, force: true });
	}
});
