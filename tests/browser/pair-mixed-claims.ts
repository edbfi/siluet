import { realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { expect, type Locator, type Page, type Request, type Response } from "@playwright/test";
import { sql } from "drizzle-orm";
import { originalName } from "../../src/lib/server/db/gallery-original";
import { firstPairWork } from "../../src/lib/server/db/pair-completion";
import { providerStore } from "../../src/lib/server/db/provider-store";
import { shortJobId } from "../../src/lib/shared/jobs/short-id";
import { pairJpegPins } from "../fixtures/video/pair-jpegs";
import { fileIdentity } from "./mixed-gallery";
import { ownerRequest } from "./owner-session";
import type { pairMixedProvider } from "./pair-mixed-provider";
import { checkSaveClaim } from "./pair-save-fixture";
import { loadSavedVideo, playAfterSeek, playsH264 } from "./saved-video-playback";
import { oversized } from "./seedream-library";

type Provider = Awaited<ReturnType<typeof pairMixedProvider>>;
type Jobs = Awaited<ReturnType<Provider["queue"]>>[];

export async function checkMixedClaims(
	archive: string,
	directory: string,
	jobs: Jobs,
	provider: Provider,
) {
	expect(jobs).toHaveLength(2);
	const { openInstallation, markerVersion }: typeof import("../../src/lib/server/db/installation") =
		await import(resolve(archive, "src/lib/server/db/installation.ts"));
	expect(markerVersion).toBe("p15");
	const installation = await openInstallation(directory);
	try {
		// The prior clip and png67 are unrelated Poyo jobs.
		const rows = await installation.use((tx) =>
			tx.all<{ id: string }>(sql`SELECT id FROM image_job WHERE provider='toapis' ORDER BY id`),
		);
		expect(rows.map(({ id }) => id)).toEqual(jobs.map(({ id }) => id).sort());
		const revisions: string[][] = [];
		for (const [i, queued] of jobs.entries()) {
			// Authenticate the job, task and both original revisions before checking publication.
			const work = await installation.use((tx) =>
				firstPairWork(tx, queued.id, Date.now(), "settle"),
			);
			if (!work) throw new Error("Missing signed mixed pair.");
			const video = provider.videos[i];
			checkSaveClaim(work.job, queued, video.task);
			const pair: string[] = [];
			for (const [index, item] of [video, provider.images[i]].entries()) {
				const position = index + 1;
				const member = work.members.find((m) => m.position === position);
				if (!member?.original) throw new Error("Missing mixed pair original.");
				const shape = index === 0 ? provider.fixture : pairJpegPins.maximum;
				const size = i === 0 ? shape.bytes : 512 * 2 ** 20;
				const digest = item.expectedSha256;
				expect(member).toMatchObject({
					size,
					digest,
					available: 1,
					attempt: null,
					due: null,
					hold: null,
					rank: null,
					...(i === 0
						? {
								outcome: "saved",
								revision: member.original,
								classification: "verified",
								reason: null,
								width: shape.width,
								height: shape.height,
								duration_ms: index === 0 ? 46_000 : null,
							}
						: {
								outcome: "unsupported",
								revision: null,
								classification: "unsupported",
								reason: "size",
								saved_at: null,
							}),
				});
				expect(await fileIdentity(join(directory, originalName(member.original)))).toEqual({
					size,
					sha256: digest,
				});
				pair.push(member.original);
			}
			revisions.push(pair);
		}
		await providerStore(installation).remove("toapis");
		return { directory: await realpath(directory), revisions };
	} finally {
		await installation.close();
	}
}

async function checkPlayback(
	page: Page,
	origin: string,
	path: string,
	revision: string,
	video: Provider["videos"][number],
) {
	const media = `${origin}${path}/media/1/${revision}`;
	const poster = `${origin}${path}/poster/1/${revision}`;
	for (const [start, expected] of [
		[0, video.first],
		[video.size - 32, video.last],
	] as const) {
		const range = `${start}-${start + 31}`;
		const response = await ownerRequest(page).get(media, {
			headers: { origin, range: `bytes=${range}` },
		});
		expect(response.status()).toBe(206);
		expect(response.headers()["content-range"]).toBe(`bytes ${range}/${video.size}`);
		expect(await response.body()).toEqual(expected);
	}
	const posts: number[] = [];
	const ranges: number[] = [];
	const watch = (r: Response) => {
		if (r.url() === poster && r.request().method() === "POST") posts.push(r.status());
		if (r.url() === media && r.status() === 206)
			ranges.push(Number(r.headers()["x-siluet-length"]));
	};
	page.on("response", watch);
	try {
		const player = await loadSavedVideo(page);
		await expect(player).toHaveAttribute("src", `${path}/playback/1/${revision}`);
		if (!(await playsH264(player))) {
			await expect(
				page.getByText("This browser can't play this video.", { exact: false }),
			).toBeVisible();
			return "explicit refusal" as const;
		}
		await player.evaluate((v: HTMLVideoElement) => {
			v.muted = true;
		});
		await playAfterSeek(player, 1);
		await expect.poll(() => posts, { timeout: 15_000 }).toEqual([204]);
		expect(ranges.length).toBeGreaterThan(0);
		expect(ranges.every((size) => size > 0 && size <= 2 ** 20)).toBe(true);
		return "frame presented" as const;
	} finally {
		page.off("response", watch);
	}
}

async function checkExport(
	page: Page,
	group: Locator,
	url: string,
	directory: string,
	source: { size: number; sha256: string },
) {
	const [response] = await Promise.all([
		page.waitForResponse(url),
		group.getByRole("button", { name: "Export on this machine", exact: true }).press("Enter"),
	]);
	expect(response.request().method()).toBe("POST");
	expect(response.status()).toBe(200);
	const { path } = await response.json();
	expect(dirname(path)).toBe(join(directory, "exports"));
	await expect(group).toContainText(`Exported to ${path}`);
	expect(await fileIdentity(path)).toEqual(source);
	return basename(path);
}

export async function checkMixedOffline(
	page: Page,
	origin: string,
	[{ id }, { id: oversizedId }]: Jobs,
	{ videos, images, fixture }: Provider,
	{ directory, revisions: [saved, originals] }: Awaited<ReturnType<typeof checkMixedClaims>>,
) {
	const path = `/gallery/${id}`;
	const accesses: string[] = [];
	const watch = (r: Request) => {
		const { pathname } = new URL(r.url());
		if (pathname.includes("/original/") || pathname.startsWith(`/gallery/${oversizedId}`))
			accesses.push(`${r.method()} ${pathname}`);
	};
	page.context().on("request", watch);
	try {
		await page.goto(`${origin}/settings/providers/toapis`);
		await expect(page.getByText("No key is saved.", { exact: true })).toBeVisible();
		await page.goto(`${origin}/gallery`);
		const tile = page.locator(`a[href="${path}"]`);
		await expect(tile).toContainText("Video and last frame");
		await expect(tile).toContainText("▶");
		await expect(page.locator(`a[href^="/gallery/${oversizedId}"]`)).toHaveCount(0);
		await tile.click();
		await expect(
			page.getByText("The last frame has different dimensions from the video."),
		).toBeVisible();
		const still = page.getByAltText("Saved last frame");
		await expect
			.poll(
				() => still.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]),
				{ timeout: 30_000 },
			)
			.toEqual([5000, 4000]);
		const viewing = await checkPlayback(page, origin, path, saved[0], videos[0]);
		for (const [i, item] of [videos[0], images[0]].entries()) {
			const name = i === 0 ? "Video" : "Last frame";
			const group = page.getByRole("region", { name, exact: true });
			const shape = i === 0 ? fixture : pairJpegPins.maximum;
			await expect(group).toContainText(`${shape.width} × ${shape.height}`);
			const link = group.getByRole("link", { name: `Download ${name.toLowerCase()}`, exact: true });
			const suffix = `${i + 1}/${saved[i]}`;
			await expect(link).toHaveAttribute("href", `${path}/media/${suffix}?download=1`);
			const [download] = await Promise.all([page.waitForEvent("download"), link.press("Enter")]);
			expect(await fileIdentity(await download.path())).toEqual(item.identity());
			const output = await checkExport(
				page,
				group,
				`${origin}${path}/export/${suffix}`,
				directory,
				item.identity(),
			);
			expect(output.endsWith(i === 0 ? ".mp4" : ".jpg")).toBe(true);
		}
		await page.goto(`${origin}/jobs/${oversizedId}`);
		const row = page.locator(`#job-${oversizedId}`);
		const files = row.getByRole("list", { name: "Original files" });
		await expect(files.locator("legend")).toHaveText([
			`File 1 · Video · ${oversized}`,
			`File 2 · Last frame · ${oversized}`,
		]);
		await expect(row.getByText(/Unverified or damaged files may be unsafe to open/)).toBeVisible();
		await expect(row.locator("img,video,a[href*='/original/'],a[href*='/gallery/']")).toHaveCount(
			0,
		);
		expect(accesses).toEqual([]);
		const routes = originals.map(
			(revision, i) => `/jobs/${oversizedId}/original/${i + 1}/${revision}`,
		);
		for (const [i, item] of [videos[1], images[1]].entries()) {
			const group = files.getByRole("listitem").nth(i);
			const output = await checkExport(page, group, origin + routes[i], directory, item.identity());
			expect(output).toMatch(
				new RegExp(`^siluet-original-${shortJobId(oversizedId)}-${i + 1}-[a-f0-9-]{36}\\.bin$`),
			);
		}
		expect(accesses).toEqual(routes.map((route) => `POST ${route}`));
		return viewing;
	} finally {
		page.context().off("request", watch);
	}
}
