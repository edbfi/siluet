import { expect, test } from "bun:test";
import { imageJobStore } from "../../../db/image-job-store";
import { completedSet } from "../../gallery/kling-images-delivery.fixture";
import { delivery, openDelivery } from "../../gallery/original-delivery.fixture";
import { completedSeedream, completedVideo } from "../../gallery/single-delivery.fixture";
import { poyoJobs } from "./poyo";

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
