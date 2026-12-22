import { expect } from "bun:test";
import { h264Aac } from "../../../../../tests/fixtures/video/mp4-boxes";
import type { ImageJob } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import type { RuntimeInstallation } from "../../db/runtime-installation";
import { toapisVideoSubmitUrl } from "../../providers/toapis/video";
import { createAutoSave } from "../gallery/auto-save";
import { createJobTracking } from "../jobs/tracking";

export async function expectVideoRecovery(db: RuntimeInstallation, job: ImageJob, now: number) {
	const taskId = "recovered-task";
	let time = now + 6000;
	const credentials = providerStore(db);
	const lookups: string[] = [];
	let downloads = 0;
	const jobs = createJobTracking(db, credentials, {
		now: () => time,
		random: () => 0,
		scheduleRead: () => () => {},
		fetch: async (url) => {
			lookups.push(url);
			return Response.json({
				id: taskId,
				object: "generation.task",
				model: job.model,
				client_business_id: lookups.length === 1 ? "wrong-business" : job.business_id,
				status: "completed",
				expires_at: Math.floor((time + 3_600_000) / 1000),
				result: {
					type: "video",
					data: [{ url: "https://cdn.example.net/clip.mp4", format: "mp4" }],
				},
			});
		},
		onDelivery: (id, delivery) => save.deliver(id, delivery),
	});
	const save = createAutoSave(db, {
		now: () => time,
		readForSave: jobs.readForSave,
		readability: credentials.jobReadability,
		transport: {
			resolve: async () => "93.184.216.34",
			request: async () =>
				++downloads <= 3
					? new Response(null, { status: 404 })
					: new Response(new Uint8Array(h264Aac())),
		},
	});
	try {
		await jobs.resume();
		save.start();
		await jobs.lookup(job.id);
		expect((await jobs.list())[0]).toMatchObject({
			state: "unknown",
			canLookup: true,
			taskId: null,
		});
		expect(downloads).toBe(0);
		time += 6000;
		await jobs.lookup(job.id);
		await save.idle();
		for (const wait of [30_000, 120_000]) {
			time += wait;
			save.start();
			await save.idle();
		}
		expect((await jobs.list())[0]).toMatchObject({ taskId, library: "failed", retryable: true });
		expect(await save.retry(job.id)).toBe(true);
		await save.idle();
		expect((await jobs.list())[0]).toMatchObject({ library: "saved" });
		expect(downloads).toBe(4);
		expect(lookups.slice(0, 2)).toEqual(
			Array(2).fill(`${toapisVideoSubmitUrl}/${job.business_id}`),
		);
	} finally {
		await jobs.close();
		await save.close();
	}
}

/** Complete a sent file job, or one whose acknowledgement was lost, with the given result link, and return what Jobs then shows. */
export async function completeFileJob(
	db: RuntimeInstallation,
	job: ImageJob,
	now: number,
	url: string,
) {
	const credentials = providerStore(db);
	const time = now + 60_000;
	let downloads = 0;
	const jobs = createJobTracking(db, credentials, {
		now: () => time,
		random: () => 0,
		scheduleRead: () => () => {},
		fetch: async () =>
			Response.json({
				id: job.task_id ?? "recovered-task",
				object: "generation.task",
				model: job.model,
				client_business_id: job.business_id,
				status: "completed",
				expires_at: Math.floor((time + 3_600_000) / 1000),
				result: { type: "video", data: [{ url, format: "mp4" }] },
			}),
		onDelivery: (id, delivery) => save.deliver(id, delivery),
	});
	const save = createAutoSave(db, {
		now: () => time,
		readForSave: jobs.readForSave,
		readability: credentials.jobReadability,
		transport: {
			resolve: async () => "93.184.216.34",
			request: async () => {
				downloads++;
				return new Response(new Uint8Array(h264Aac()));
			},
		},
	});
	try {
		await jobs.resume();
		save.start();
		await (job.state === "unknown" ? jobs.lookup(job.id) : jobs.refresh(job.id));
		await save.idle();
		const shown = (await jobs.list()).find(({ id }) => id === job.id);
		return { library: shown?.library, message: shown?.message, downloads };
	} finally {
		await jobs.close();
		await save.close();
	}
}

export const returnedMessage =
	"The returned link matches a video or audio file you submitted, so Siluet didn’t save it. Check provider history.";
