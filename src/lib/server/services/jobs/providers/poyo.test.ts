import { describe, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { type ImageJob, imageJobStore } from "../../../db/image-job-store";
import { completedSet } from "../../gallery/kling-images-delivery.fixture";
import { delivery, now, openDelivery } from "../../gallery/original-delivery.fixture";
import { completedSeedream, completedVideo } from "../../gallery/single-delivery.fixture";
import { sharedReviewId } from "../../queue/review-signature";
import { poyoJobs } from "./poyo";
import { held } from "./status";

for (const [kind, complete] of [
	["Kling", completedSet],
	["Seedream", completedSeedream],
	["H3", completedVideo],
] as const)
	test(`${kind} original delivery checks each reported model before reading files or credits`, async () => {
		await using fixture = await openDelivery();
		const { id } = await complete(fixture);
		const job = await imageJobStore(fixture.db).get(id);
		if (!job) throw Error("Missing guarded job");
		const file = { file_type: kind === "H3" ? "video" : "image", file_url: delivery.url };
		const status = (fields: object, envelope: object = {}) => {
			const read = poyoJobs(fixture.db, async () =>
				Response.json({
					code: 200,
					...envelope,
					data: {
						task_id: job.task_id,
						status: "finished",
						credits_amount: 64,
						files: kind === "Kling" ? [file, file] : [file],
						...fields,
					},
				}),
			).statusReader({ key: "fixture", revision: job.revision });
			if (!read) throw Error("Missing reader");
			return read(job);
		};
		const paused = { kind: "paused", reason: "unknown-status", retryAfter: null } as const;
		expect(await status({ model: "different" })).toEqual(paused);
		expect(await status({ model: job.model, model_id: null })).toEqual(paused);
		expect(await status({ model_id: job.model }, { model: "different" })).toEqual(paused);
		for (const fields of [{}, { model: job.model, model_id: job.model }])
			expect(await status(fields)).toMatchObject({
				kind: "observed",
				state: "completed",
				...(kind === "Kling"
					? { resultSet: [{ url: delivery.url }, { url: delivery.url }] }
					: { resultUrl: delivery.url }),
			});
	});

test("ordinary Kling set jobs retain their task-only status contract", async () => {
	await using fixture = await openDelivery();
	const { id } = await completedSet(fixture, 2, {});
	const job = await imageJobStore(fixture.db).get(id);
	if (!job) throw Error("Missing legacy set job");
	const read = poyoJobs(fixture.db, async () =>
		Response.json({
			code: 200,
			data: { task_id: job.task_id, model_id: "different", status: "running" },
		}),
	).statusReader({ key: "fixture", revision: job.revision });
	if (!read) throw Error("Missing reader");
	expect(await read(job)).toMatchObject({ kind: "observed", state: "running" });
});

describe("Seedance Pro completed task", () => {
	const model = "seedance-1.0-pro";
	const task = "saved-task";
	const input = "https://media.example.org/input.mp4";
	const clip = { file_type: "video", file_url: "https://media.example.org/clip.mov" };
	const data = { task_id: task, status: "finished", credits_amount: 43, files: [clip] };
	const shared = { distinctOutput: (url: unknown) => url !== input };
	const binding = (version: number) => `original-shared-single-v${version}:${"a".repeat(64)}`;

	/** A stored job is authenticated before this reader runs, so only its routing fields matter. */
	async function setup() {
		const f = await openDelivery();
		const id = sharedReviewId(now);
		await f.db.use((db) =>
			db.run(sql`INSERT INTO image_job
				(id,binding,provider,model,operation,revision,quote,state,created_at,submission_recorded_at,task_id,video_terms,save_seconds)
				VALUES (${id},${binding(6)},'poyo',${model},'text-to-video',1,'{}','completed',${now - 1000},${now},${task},'[]',10)`),
		);
		const job = await imageJobStore(f.db).get(id);
		if (!job) throw Error("Missing trial");
		const sent: string[] = [];
		const reader = (body: object) => {
			const read = poyoJobs(f.db, async (url, { method }) => {
				sent.push(`${method} ${url}`);
				return Response.json(body);
			}).statusReader({ key: "fixture", revision: 1 });
			if (!read) throw Error("Missing reader");
			return read;
		};
		const read = (change: Partial<ImageJob> = {}, body: object = { code: 200, data }) =>
			reader(body)({ ...job, ...change }, shared);
		/** Tracking passes no output check when the claim failed authentication. */
		const unproven = () => reader({ code: 200, data })(job);
		return { read, unproven, sent, [Symbol.asyncDispose]: () => f[Symbol.asyncDispose]() };
	}

	test("reads the sealed task once and keeps an unsupported container for export", async () => {
		await using f = await setup();
		for (const file of [clip, { ...clip, format: "mov", content_type: "video/quicktime" }]) {
			const observation = await f.read({}, { code: 200, data: { ...data, files: [file] } });
			expect(observation).toMatchObject({
				kind: "observed",
				state: "completed",
				resultUrl: clip.file_url,
				billing: { status: "reported", credits: "43" },
			});
			expect(observation).not.toHaveProperty("unsupportedVideoResult");
			expect(f.sent.splice(0)).toEqual([`GET https://api.poyo.ai/api/generate/status/${task}`]);
		}
	});

	test("a reply for another task or model settles nothing", async () => {
		await using f = await setup();
		const paused = { kind: "paused", reason: "unknown-status", retryAfter: null } as const;
		for (const fields of [{ task_id: "other" }, { model: "happywan" }, { model_id: null }])
			expect(await f.read({}, { code: 200, data: { ...data, ...fields } })).toEqual(paused);
		expect(await f.read({}, { code: 200, model: "happywan", data })).toEqual(paused);
	});

	test("an input echoed as the result is never offered for download", async () => {
		await using f = await setup();
		const files = [{ ...clip, file_url: input }];
		expect(await f.read({}, { code: 200, data: { ...data, files } })).toMatchObject({
			state: "completed",
			unsupportedVideoResult: true,
			resultUrl: null,
		});
	});

	test("other models, versions, credentials and open tasks send nothing", async () => {
		await using f = await setup();
		for (const change of [
			{ model: "happywan" },
			{ model: "happywan-prime" },
			{ model: "seedance-1.0-pro-fast" },
			{ binding: binding(5) },
			{ binding: binding(7) },
			{ binding: "original-shared-single-v6:broken" },
			{ binding: undefined },
			{ revision: 2 },
			{ provider: "toapis" as const },
			{ state: "waiting" as const },
			{ state: "running" as const },
			{ state: "failed" as const },
		])
			expect(await f.read(change), JSON.stringify(change)).toEqual(held);
		expect(await f.unproven()).toEqual(held);
		expect(f.sent).toEqual([]);
	});

	test("HappyWan versions keep their own reader", async () => {
		await using f = await setup();
		for (const version of [2, 3, 4, 5, 7])
			for (const model of ["happywan", "happywan-prime"]) {
				const change = { model, binding: binding(version) };
				expect(await f.read(change)).toMatchObject({ resultUrl: clip.file_url });
				// Only HappyWan refuses a result that declares another container.
				const files = [{ ...clip, format: "mov" }];
				expect(await f.read(change, { code: 200, data: { ...data, files } })).toMatchObject({
					unsupportedVideoResult: true,
				});
			}
	});
});
