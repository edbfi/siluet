import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { h264Aac } from "../../../../../tests/fixtures/video/mp4-boxes";
import { wan26TextKey } from "../../../shared/media-catalog/toapis-video-rows";
import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import { type ImageJob, imageJobStore } from "../../db/image-job-store";
import { deliveryIdentity } from "../../db/job-delivery";
import { providerStore } from "../../db/provider-store";
import { createVideoAccess } from "../providers/video-access";
import { createDerivedVideoQueue, parseDerivedVideoRequest } from "../queue/derived-video";
import { downloadVideo } from "../video-media/download";
import { createAutoSave } from "./auto-save";
import { createGallery } from "./gallery";
import { type DeliveryFixture, now, openDelivery } from "./original-delivery.fixture";

async function completedWan({ db }: DeliveryFixture) {
	const store = providerStore(db);
	await store.save("toapis", "fixture-key", now, false, 0);
	await db.use((tx) =>
		tx.run(sql`INSERT INTO provider_inventory VALUES
		('toapis',${toapisOrigin},'video',1,1,${now},'succeeded','["wan2.6"]')`),
	);
	const queue = await createDerivedVideoQueue(db, createVideoAccess(db, store), async () => {}, {
		now: () => now,
		feeds: async () => ({}),
	});
	const operationKey = { ...wan26TextKey, operation: "first-frame-to-video" };
	const input = parseDerivedVideoRequest(
		{
			operationKey,
			count: 1,
			retryLimit: 0,
			acceptUnknown: false,
			draft: {
				model: operationKey.model,
				operation: operationKey.operation,
				prompt: "A rising tide",
				frames: ["http://frame.example.org/harbour.jpg"],
				referenceAudio: "http://audio.example.org/tide.mp3?sig=private#chorus",
				options: {
					duration: 5,
					resolution: "720p",
					audio: false,
					watermark: true,
					prompt_extend: false,
				},
			},
		},
		"review",
	);
	if (!input) throw Error("Missing Wan draft");
	const review = await queue.review("owner", input);
	if (!("token" in review)) throw Error("Missing Wan Review");
	const result = await queue.submit("owner", {
		...input,
		token: review.token,
		acceptUnknown: true,
	});
	if (!("jobId" in result)) throw Error("Missing Wan claim");
	const job = await db.use((tx) =>
		tx.get<ImageJob>(sql`UPDATE image_job
		SET state='completed',task_id='task',save_due=${now},submission_recorded_at=${now}
		WHERE id=${result.jobId} RETURNING *`),
	);
	if (!job) throw Error("Missing completed Wan job");
	return job;
}

test.each([
	["signer", "retry"],
	["signer", "DNS"],
	["signer", "stream"],
	["signer", "publication"],
	["binding", "retry"],
	["binding", "DNS"],
	["binding", "stream"],
	["binding", "publication"],
])("Wan loses its %s during %s", async (field, phase) => {
	await using f = await openDelivery();
	const job = await completedWan(f);
	let time = now;
	const invalidate = () =>
		f.db.use((tx) =>
			tx.run(
				field === "binding"
					? sql`UPDATE image_job SET binding=${"ab".repeat(32)} WHERE id=${job.id}`
					: phase === "retry"
						? sql`DELETE FROM image_review_key`
						: sql`UPDATE image_review_key SET secret=${"ab".repeat(32)}`,
			),
		);
	f.worker = createAutoSave(f.db, {
		now: () => time,
		readability: providerStore(f.db).jobReadability,
		readForSave: async () => {
			f.calls.push("status");
			return { kind: "failed" };
		},
		transport: {
			resolve: async () => {
				f.calls.push("resolve");
				if (phase === "DNS") await invalidate();
				return "93.184.216.34";
			},
			request: async () => {
				f.calls.push("download");
				if (phase === "retry" && time === now) return new Response(null, { status: 404 });
				const clip = new Uint8Array(h264Aac());
				if (phase !== "stream") return new Response(clip);
				// Revoke between the first body read and the final one.
				let first = true;
				return new Response(
					new ReadableStream(
						{
							async pull(controller) {
								if (first) {
									first = false;
									controller.enqueue(clip.subarray(0, 100));
									return;
								}
								await invalidate();
								controller.enqueue(clip.subarray(100));
								controller.close();
							},
						},
						{ highWaterMark: 0 },
					),
				);
			},
		},
		transferVideo: async (...args) => {
			const bytes = await downloadVideo(...args);
			f.calls.push("transferred");
			if (phase === "publication") await invalidate();
			return bytes;
		},
	});
	f.worker.deliver(job.id, {
		url: "https://cdn.example.org/tide.mp4",
		fallback: null,
		guardedInput: deliveryIdentity(job),
	});
	f.worker.start();
	await f.worker.idle();
	if (phase === "retry") {
		expect((await imageJobStore(f.db).get(job.id))?.save_tries).toBe(1);
		await invalidate();
		time += 30_000;
		f.worker.start();
		await f.worker.idle();
	}
	expect(f.calls).toEqual([
		"resolve",
		...(phase === "DNS" ? [] : ["download"]),
		...(phase === "publication" ? ["transferred"] : []),
	]);
	expect(await createGallery(f.db).get(job.id)).toBeNull();
	expect(await imageJobStore(f.db).get(job.id)).toMatchObject({
		save_hold: "unsupported",
		save_attempt: null,
		save_due: null,
	});
});

test("an authenticated Wan job cannot use a cached URL issued for another task", async () => {
	await using f = await openDelivery();
	const job = await completedWan(f);
	const stale = { ...deliveryIdentity(job), task_id: "other" };
	f.start(job.id, undefined, null, h264Aac(), () => ({
		url: "https://cdn.example.org/tide.mp4",
		fallback: null,
		guardedInput: stale,
	}));
	await f.worker?.idle();
	expect(f.calls).toBeEmpty();
	expect(await createGallery(f.db).get(job.id)).toBeNull();
	expect((await imageJobStore(f.db).get(job.id))?.save_hold).toBe("unsupported");
});
