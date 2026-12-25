import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import type { Activity } from "../../src/lib/activity/activity";
import { isMoving } from "../../src/lib/activity/activity";
import { reel, sketch } from "../../src/lib/composer/models.fixture";
import type { ModelSpec } from "../../src/lib/core/model";
import type { GalleryItem, JobDetail, SendRequest } from "../../src/lib/jobs/types";
import type { MediaItem } from "../../src/lib/media/types";

/** The studio's jobs and files as a test sets them. The test build reads them from this file. */
export type FixtureStudio = {
	jobs: JobDetail[];
	gallery: GalleryItem[];
	catalog: { models: ModelSpec[]; builtAt: string; needsUpdate: boolean };
};
export const studioFile = "studio.json";

export const fixtureFiles: MediaItem[] = [
	{ id: "tide.webp", name: "Tide study.webp", type: "image/webp" },
	{ id: "tide.webm", name: "Tide loop.webm", type: "video/webm" },
	{ id: "tide.svg", name: "Tide lines.svg", type: "image/svg+xml" },
];
const [image, video, drawing] = fixtureFiles as [MediaItem, MediaItem, MediaItem];

const own = (spec: ModelSpec): ModelSpec => ({ ...spec, provider: "fixture" });
const extend = own({
	...reel,
	operation: "extend",
	input: {
		...reel.input,
		properties: { ...reel.input.properties, video_url: { type: "string", format: "uri" } },
	},
});

export const fixtureJob = (id: string, change: Partial<JobDetail> = {}): JobDetail => ({
	job: id,
	title: "Sketch 1",
	provider: "Fixture Provider",
	state: "done",
	model: { provider: "fixture", operation: "generate", id: "sketch-1" },
	output: "image",
	createdAt: Date.now() - 60_000,
	batch: { id: `batch-${id}`, position: 1, jobs: 1 },
	files: [],
	estimate: { known: true, amount: 4, currency: "credits", basis: "exact" },
	actions: [],
	options: [],
	links: [],
	related: [],
	...change,
});

const savedAt = new Date().setHours(12, 0, 0, 0);
export const firstStudio: FixtureStudio = {
	jobs: [
		fixtureJob("tide", {
			task: "task-tide",
			files: [image, video],
			charge: { state: "settled", amount: 3.5, currency: "credits" },
			input: { prompt: "Tide over black sand", n: 2 },
			options: [{ label: "Count", value: 2 }],
			actions: ["remove"],
		}),
	],
	gallery: [
		{ ...image, kind: "image", job: "tide", title: "Sketch 1", savedAt, size: 24_100 },
		{ ...video, kind: "video", job: "tide", title: "Sketch 1", savedAt, size: 5_300_000 },
		{ ...drawing, kind: "other", title: "Sketch 1", savedAt: savedAt - 1000, size: 900 },
	],
	catalog: {
		models: [own(sketch), own(reel), extend],
		builtAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
		needsUpdate: false,
	},
};

/** Changes what the test build reads. */
export async function changeStudio(
	folder: string,
	change: (studio: FixtureStudio) => Partial<FixtureStudio>,
) {
	const path = join(folder, studioFile);
	const studio: FixtureStudio = JSON.parse(await readFile(path, "utf8"));
	// Replaced in one step, because the studio may read it at any moment.
	const draft = `${path}.${crypto.randomUUID()}`;
	await writeFile(draft, JSON.stringify({ ...studio, ...change(studio) }));
	await rename(draft, path);
}

/**
 * Answers a page's sends, uploads, job actions and activity polls, and turns each send into jobs that
 * wait. It creates jobs once for each Send ID, as the studio does.
 */
export async function answerJobs(page: Page, folder: string) {
	const sends = new Map<string, SendRequest>();
	const seen = { sends: [] as SendRequest[], uploads: [] as string[], actions: [] as string[] };
	let writing: Promise<unknown> = Promise.resolve();

	await page.route("**/attachments/*", async (route) => {
		const request = route.request();
		seen.uploads.push(`${request.method()} ${request.headers()["x-file-name"] ?? ""}`.trim());
		if (request.method() === "DELETE") return route.fulfill({ status: 204 });
		return route.fulfill({ json: { treatment: "cleaned" } });
	});
	await page.route("**/send", async (route) => {
		const request: SendRequest = route.request().postDataJSON();
		seen.sends.push(request);
		const jobs = Array.from({ length: request.jobs }, (_, at) => `${request.sendId}-${at + 1}`);
		if (!sends.has(request.sendId)) {
			sends.set(request.sendId, request);
			const made = jobs.map((id, at) =>
				fixtureJob(id, {
					state: "waiting",
					title: request.model.id === "sketch-1" ? "Sketch 1" : "Reel 2",
					model: request.model,
					createdAt: Date.now(),
					batch: { id: request.sendId, position: at + 1, jobs: jobs.length },
					estimate: request.estimate,
					input: request.input,
					actions: ["cancel"],
				}),
			);
			writing = writing.then(() =>
				changeStudio(folder, (studio) => ({ jobs: [...made, ...studio.jobs] })),
			);
			await writing;
		}
		return route.fulfill({ json: { jobs } });
	});
	await page.route(/\/jobs\/[^/]+\/(?:cancel|resume|check|save|remove)$/, async (route) => {
		const [, id = "", action = ""] = /\/jobs\/([^/]+)\/([^/]+)$/.exec(route.request().url()) ?? [];
		seen.actions.push(action);
		await changeStudio(folder, ({ jobs }) => ({
			jobs:
				action === "remove"
					? jobs.filter(({ job }) => job !== id)
					: jobs.map((job) =>
							job.job === id && action === "cancel"
								? { ...job, state: "not-sent", actions: ["remove"] }
								: job,
						),
		}));
		return route.fulfill({ status: 204 });
	});
	await page.route("**/activity", async (route) => {
		// A poll can still arrive while the test is being cleaned up.
		const text = await readFile(join(folder, studioFile), "utf8").catch(() => null);
		if (!text) return route.abort();
		const { jobs }: FixtureStudio = JSON.parse(text);
		const items = jobs
			.filter(isMoving)
			.map(({ job, title, provider, state, progress, upload }) => ({
				job,
				title,
				provider,
				state,
				progress,
				upload,
			}));
		return route.fulfill({
			json: { items: items.slice(0, 8), more: Math.max(0, items.length - 8) } satisfies Activity,
		});
	});
	return seen;
}
