import { expect, test } from "bun:test";
import type { JobDetail } from "../core/contract";
import type { ModelSpec } from "../core/model";
import { reel, reserved, sketch } from "../core/models.fixture";
import { reuse } from "./reuse";

const extend: ModelSpec = { ...reel, operation: "video.extend" };
const elsewhere: ModelSpec = { ...reel, provider: "south" };
const models = [sketch, reel, extend, elsewhere];
const job: JobDetail = {
	job: "job-1",
	title: "Sketch 1",
	provider: "North",
	state: "done",
	details: "1",
	model: { provider: "north", operation: "generate", id: "sketch-1" },
	output: "image",
	createdAt: 0,
	batch: { id: "b", position: 1, jobs: 1 },
	task: "task-1",
	files: [],
	estimate: { known: false, text: "" },
	actions: [],
	options: [
		{ label: "Count", value: 2 },
		{ label: "Size", value: "16:9" },
		{ label: "Gone", value: true },
	],
	links: [],
	related: [],
};

test("run again uses the saved request exactly, without adding or dropping anything", () => {
	const input = { prompt: "A harbor", unlisted: 1 };
	expect(reuse({ ...job, input }, models, reserved).again).toEqual({
		name: "Sketch 1",
		output: "image",
		model: job.model,
		input,
	});
});

test("run again without a saved request fills in the options that are known", () => {
	expect(reuse(job, models, reserved).again.input).toEqual({ n: 2, size: "16:9" });
	expect(reuse(job, [], reserved).again.input).toEqual({});
});

test("a finished task is offered to the operations of related models that take one", () => {
	expect(reuse(job, models, reserved).uses).toEqual([]);
	const clip = { ...job, model: { ...job.model, id: "reel-1" } };
	const { uses } = reuse(clip, models, reserved);
	expect(uses.map(({ name }) => name)).toEqual(["Reel 2 (Extend)", "Reel 2 (Generate)"]);
	expect(uses[0]).toMatchObject({
		output: "video",
		model: { provider: "north", operation: "video.extend", id: "reel-2" },
		input: { parent_task_id: "task-1", duration: 5, camera: { move: "still" } },
	});
	expect(uses[0]).not.toHaveProperty("continues");
	expect(reuse({ ...clip, state: "running" }, models, reserved).uses).toEqual([]);
});

test("a job that waits for input names itself as the one to continue", () => {
	const next = { operation: "video.extend", input: { parent_task_id: "task-1" } };
	const waiting = { ...job, state: "needs-input", next } as const;
	expect(reuse(waiting, models, reserved).next).toMatchObject({
		continues: "job-1",
		model: { operation: "video.extend", id: "reel-2" },
		input: { parent_task_id: "task-1" },
	});
	expect(reuse(waiting, [sketch], reserved).next).toBeUndefined();
});
