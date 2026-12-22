import { expect, test } from "bun:test";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { happyWanClips } from "../../../../../tests/fixtures/video/happywan";
import {
	type BoundOverride,
	type ClipShape,
	writeTextFrameBounds,
} from "../../../../../tests/fixtures/video/text-frame-mp4";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { createVideoAccess } from "../providers/video-access";
import { capture } from "../queue/contracts/original-delivery";
import { sharedVersion } from "../queue/contracts/shared-video-binding";
import { videoDispatchCheck } from "../queue/contracts/video-dispatch";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "../queue/derived-video";
import { createAutoSave } from "./auto-save";
import { captureOriginal } from "./capture";
import { createGallery } from "./gallery";
import { type DeliveryFixture, now, openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { day } from "./seedream-save.fixture";
import { videoInput, videoQueue } from "./single-delivery.fixture";

export const verified = { classification: "verified", reason: null, available: true };
export const refused = (reason: string) => ({
	classification: "unsupported",
	reason,
	available: true,
});

/** A documented length at the frame rate the providers use. */
export const tenSeconds = (width: number, height: number): ClipShape => ({
	width,
	height,
	seconds: 10,
	fps: 24,
});

export async function writeClip(f: DeliveryFixture, shape: ClipShape, limits: BoundOverride = {}) {
	const path = join(f.db.directory, "fixture.mp4");
	await writeTextFrameBounds(path, shape, limits);
	return path;
}

async function completedH3(f: DeliveryFixture) {
	const queue = await videoQueue(f, undefined, undefined, undefined, true);
	const input = videoInput();
	const { token } = await queue.review("owner", input);
	const result = await queue.submit("owner", { ...input, token, acceptTerms: true });
	if (!("jobId" in result)) throw Error("Missing H3 claim");
	return (await f.complete(result.jobId)).id;
}

async function completedHappyWan(f: DeliveryFixture) {
	const operationKey = {
		provider: "poyo",
		model: "happywan",
		route: "POST /api/generate/submit",
		operation: "text-to-video",
	} as const;
	const row = derivedVideoRows.row(operationKey);
	if (!row) throw Error("Missing HappyWan row");
	const draft = createDerivedVideoDraft(row, "Moonlit lake");
	const request = parseDerivedVideoRequest({
		operationKey,
		draft: { ...draft, options: { ...draft.options, resolution: "1080p", duration: 12 } },
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	if (!request) throw Error("Invalid HappyWan request");
	const queue = await createDerivedVideoQueue(
		f.db,
		createVideoAccess(f.db, providerStore(f.db)),
		async (id, key, target, proof) => {
			const store = imageJobStore(f.db);
			const check = videoDispatchCheck(id, key, target, now, undefined, proof);
			await store.beginDispatch(id, "poyo", now, check);
			const accepted = { kind: "accepted", taskId: "task" } as const;
			await store.recordSubmission(id, accepted, now, 0, undefined, undefined, check);
		},
		{ now: () => now, feeds: async () => ({}) },
	);
	const review = await queue.review("owner", request);
	if (!("token" in review)) throw Error("Missing HappyWan Review");
	const result = await queue.submit("owner", {
		...request,
		token: review.token,
		acceptUnknown: true,
		acknowledgeD4: true,
	});
	if (!("jobId" in result)) throw Error("Missing HappyWan claim");
	return (await f.complete(result.jobId)).id;
}

/** Commit a file as the worker's transfer does. The hold stops the worker doing it for a trial. */
export async function commitCapture(f: DeliveryFixture, id: string, path: string, at: number) {
	const attempt = crypto.randomUUID();
	await f.db.use(async (db) => {
		await db.run(
			sql`UPDATE image_job SET save_attempt=${attempt},save_claimed_at=${at} WHERE id=${id}`,
		);
		await db.run(
			sql`INSERT INTO gallery_staging(job_id,media_position) VALUES (${id},0) ON CONFLICT DO NOTHING`,
		);
		await db.run(
			sql`UPDATE gallery_staging SET attempt=${attempt},bytes=${capture.bytes} WHERE job_id=${id}`,
		);
	});
	const reviewed = await imageJobStore(f.db).get(id);
	if (!reviewed) throw Error("Missing completed job");
	const file = await captureOriginal(
		f.db,
		{ kind: "video", url: "https://media.example.org/clip.mp4", fallback: null },
		{ resolve: async () => "93.184.216.34", request: async () => new Response(Bun.file(path)) },
		new AbortController().signal,
		capture,
	);
	expect(
		await originalStorage(f.db).publish(
			{
				jobId: id,
				attempt,
				kind: "video",
				position: 1,
				single: true,
				retryUntil: at + day,
				reviewed,
			},
			file,
		),
	).toBe("saved");
}

/** Check a committed file in a restarted worker, which must not ask a provider for anything. */
export async function classified(f: DeliveryFixture, id: string, path: string, at: number) {
	await commitCapture(f, id, path, at);
	await f.restart();
	const requests: string[] = [];
	const refuse = (name: string) => async () => {
		requests.push(name);
		throw Error("Unexpected request");
	};
	f.worker = createAutoSave(f.db, {
		now: () => at,
		readability: providerStore(f.db).jobReadability,
		readForSave: refuse("status"),
		transport: { resolve: refuse("resolve"), request: refuse("download") },
	});
	f.worker.start();
	await f.worker.idle();
	expect(requests).toEqual([]);
	expect(await imageJobStore(f.db).get(id)).toMatchObject({
		save_due: null,
		save_attempt: null,
		save_hold: null,
		save_tries: 0,
	});
	const [original] = await createGallery(f.db).originals([id]);
	const saved = await createGallery(f.db).get(id);
	return { original, saved };
}

/** Limits that a Pro trial must never change. Run them with and without its build stamp. */
export function otherVideoLimits() {
	test("a captured HappyWan file keeps its own frame and length limits", async () => {
		await using f = await openDelivery();
		const id = await completedHappyWan(f);
		expect(sharedVersion((await imageJobStore(f.db).get(id))?.binding)).toBe(7);
		const shape = { ...happyWanClips.control, width: 2206, height: 946 };
		const { original, saved } = await classified(f, id, await writeClip(f, shape), now);
		expect(original).toMatchObject(verified);
		expect(saved).toMatchObject({ width: 2206, height: 946, duration: 46 });
	});

	// Pro accepts the first file and refuses the second.
	test.each([
		["frame", tenSeconds(2176, 928), refused("dimensions")],
		["length", { ...tenSeconds(1440, 1440), seconds: 15 }, verified],
	] as const)("a captured H3 Max file keeps its own %s limit", async (_name, shape, want) => {
		await using f = await openDelivery();
		const id = await completedH3(f);
		const { original } = await classified(f, id, await writeClip(f, shape), now);
		expect(original).toMatchObject(want);
	});
}
