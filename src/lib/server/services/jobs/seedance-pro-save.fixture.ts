import { expect, spyOn } from "bun:test";
import * as fs from "node:fs/promises";
import { sql } from "drizzle-orm";
import { seedanceRequest } from "../../../../../tests/fixtures/seedance-request";
import { h3MaxShape } from "../../../../../tests/fixtures/video/real-clips";
import { active, jobUpdate } from "../../../../routes/jobs/presentation";
import { jobDetails } from "../../../../routes/jobs/rows.server";
import { galleryStagingStore } from "../../db/gallery-staging";
import { providerStore } from "../../db/provider-store";
import { createActivity } from "../activity/activity";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import type { DeliveryFixture } from "../gallery/original-delivery.fixture";
import { sealSharedJob } from "../queue/contracts/shared-video-claim";
import {
	acceptedTrial,
	due,
	finished,
	type Reader,
	statusPath,
	trackJobs,
	wire,
	withJobs,
} from "./seedance-pro.fixture";
import { createJobTracking, type OriginalDelivery } from "./tracking";

/** A completed trial with a pending Save and the link its first check handed over. */
export async function completedTrial(f: DeliveryFixture, duration = 5) {
	const trial = await acceptedTrial(f, duration);
	const sent: OriginalDelivery[] = [];
	await trial.read(trial.job, { deliver: (file) => sent.push(file) });
	f.calls.length = 0;
	const [link] = sent;
	if (!link) throw Error("Missing completed trial");
	const charges = () => galleryStagingStore(f.db).charges();
	return { ...trial, link, charges };
}
export type Completed = Awaited<ReturnType<typeof completedTrial>>;

/** Seal the same job for another build, so only its stamp differs. */
export async function sealFor({ sign, current, change }: Reader, stamp: string) {
	const job = await current();
	const { seal: _seal, taskSeal: _taskSeal, ...stored } = JSON.parse(job.contract ?? "");
	const contract = { ...stored, candidateStamp: stamp };
	const seal = sealSharedJob(sign, job, contract, "shared-single-video-claim-v1");
	const taskSeal = sign(
		"shared-single-video-task-v1",
		seal,
		job.task_id,
		job.submission_recorded_at,
	);
	await change(sql`contract=${JSON.stringify({ ...contract, seal, taskSeal })}`);
}
export const otherStamp = (stamp: string) => `${"0".repeat(40)}${stamp.slice(40)}`;

/**
 * Jobs and the real Save worker over the archive's guarded status transport. Every request
 * appears once in `requests`, so a test can show that a refused step sent nothing.
 */
export function openSave(f: DeliveryFixture) {
	const requests: string[] = [];
	const control = {
		time: due + 10_000,
		reply: async () => finished(),
		media: async (_url: URL): Promise<Response> => new Response(h3MaxShape()),
		/** Runs once the worker has asked for a status read or joined one already sent. */
		reading: () => {},
	};
	const now = () => control.time;
	wire.send = async (url) => {
		expect(new URL(url).pathname).toBe(statusPath);
		requests.push("status");
		return control.reply();
	};
	const creds = providerStore(f.db);
	const jobs = createJobTracking(f.db, creds, {
		now,
		random: () => 0,
		scheduleRead: () => {
			requests.push("schedule");
			return () => {};
		},
		fetch: seedanceRequest,
		onDelivery: (id, link) => worker.deliver(id, link),
	});
	const worker = createAutoSave(f.db, {
		now,
		readability: creds.jobReadability,
		readForSave: (id, attempt) => {
			const read = jobs.readForSave(id, attempt);
			control.reading();
			return read;
		},
		transport: {
			resolve: async () => "93.184.216.34",
			request: async (url) => {
				requests.push("download");
				return control.media(url);
			},
		},
	});
	f.worker = worker;
	const gallery = createGallery(f.db, { onRemovalCommitted: worker.discard });
	/** Start with the first check's link, or without one as after a restart. */
	async function run(id?: string, link?: OriginalDelivery) {
		if (id && link) worker.deliver(id, link);
		worker.start();
		await worker.idle();
	}
	/** Move past every cooldown and backoff, then look again. */
	async function later(delay = 3_600_000) {
		control.time += delay;
		worker.recheck();
		await worker.idle();
	}
	return {
		control,
		requests,
		jobs,
		worker,
		gallery,
		run,
		later,
		/** The Jobs page's Retry download button. */
		retry: async (id: string) => (await worker.retry(id)) || jobs.refreshPausedSave(id),
		async [Symbol.asyncDispose]() {
			await worker.close();
			f.worker = undefined;
			await jobs.close();
		},
	};
}

/** A body that stops after its first bytes until the test releases it. */
export function pausedBody() {
	const bytes = h3MaxShape();
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const media = async () =>
		new Response(
			new ReadableStream({
				async start(controller) {
					controller.enqueue(bytes.subarray(0, 3000));
					started.resolve();
					await release.promise;
					controller.enqueue(bytes.subarray(3000));
					controller.close();
				},
			}),
		);
	return { media, started: started.promise, release: release.resolve };
}

/** Run `work` after every byte is on disk, just before the file is linked and committed. */
export function beforeCommit(work: () => Promise<void> | void) {
	const link = fs.link;
	let done = false;
	return spyOn(fs, "link").mockImplementation(async (from, to) => {
		if (!done && /original-[a-f0-9]{32}$/.test(String(to))) {
			done = true;
			await work();
		}
		return link(from, to);
	});
}

/** What the job's own page, its counts, each filter and Activity say at one moment. */
export async function views(f: DeliveryFixture, id: string, at: number) {
	const now = () => at;
	const gallery = createGallery(f.db);
	const originals = await gallery.originals([id]);
	const retryRemoval = (await gallery.pendingRemovals([id])).length > 0;
	return withJobs(trackJobs(f, now), async (jobs) => {
		const detail = await jobs.detail(id);
		if (!detail) throw Error("Missing job page");
		const { job, draft } = detail;
		const shown = jobDetails(job, {
			now: at,
			detail: true,
			originals: originals.length ? originals : undefined,
			retryRemoval,
		});
		const [group] = (await jobs.overview()).items;
		const filters: string[] = [];
		for (const filter of ["active", "attention", "saved"] as const)
			if ((await jobs.overview({ filter })).total) filters.push(filter);
		const { jobReadability } = providerStore(f.db);
		const activity = await createActivity(
			f.db,
			{ read: () => undefined },
			jobReadability,
			now,
		).read();
		const counted = (counts: typeof group.counts) =>
			Object.entries(counts).flatMap(([phase, n]) => (n ? [`${n} ${phase}`] : []));
		if (draft) {
			const batch = await jobs.batch(draft.batch);
			expect(batch?.counts).toEqual(group.counts);
		}
		// A page without the Refresh button must not send anyone looking for it.
		if (!job.canRefresh) expect(JSON.stringify(shown)).not.toMatch(/refresh/i);
		return {
			page: [shown.state, shown.library || jobUpdate(job)].filter(Boolean).join(" · "),
			// What the page offers. Retry covers both a new download and a local preview.
			offers: [
				...(job.canRefresh ? ["refresh"] : []),
				...(job.retryable || job.retryPreview ? ["retry"] : []),
			],
			// The page keeps polling only while it shows work in progress.
			busy: active(job, false),
			counts: counted(group.counts),
			filters,
			activity: activity.items.map((item) => ("phase" in item ? item.phase : "dispatch")),
			recent: activity.recent.map((ending) => ending.phase),
		};
	});
}
