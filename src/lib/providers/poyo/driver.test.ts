import { expect, test } from "bun:test";
import type { Json, JsonObject } from "../../core/json";
import { answer, connect } from "../replies.fixture";
import { poyo } from "./driver";
import replies from "./fixtures/replies.json";

const { task } = replies;
const submission = { operation: "generate", model: "example", input: { prompt: "A boat" } };

function finished(data: JsonObject) {
	const body: Json = { code: 200, data: { ...replies.finished.body.data, ...data } };
	return connect(() => answer({ ...replies.finished, body })).context;
}

test("sends the model beside its input", async () => {
	const { context, sent } = connect(() => answer(replies.accepted.plain));
	await poyo.submit(context, { ...submission, reference: { field: "reference", value: "job-1" } });
	expect(sent[0].url).toBe("https://api.poyo.ai/api/generate/submit");
	expect(JSON.parse(String(sent[0].init.body))).toEqual({
		model: "example",
		input: { prompt: "A boat" },
	});
});

test("trusts neither status alone when they disagree", async () => {
	const error = { message: "Something went wrong", type: "error" };
	const outcome = async (status: number, code: number) => {
		const { context } = connect(() => answer({ source: "", status, body: { code, error } }));
		return (await poyo.submit(context, submission)).outcome;
	};
	expect(await outcome(200, 400)).toBe("refused");
	expect(await outcome(400, 500)).toBe("unknown");
	expect(await outcome(500, 400)).toBe("unknown");
	expect(await outcome(400, 200)).toBe("unknown");
	expect(await outcome(200, 200)).toBe("unknown");

	const body = { code: 400, error, data: { task_id: task } };
	const { context } = connect(() => answer({ source: "", status: 200, body }));
	expect((await poyo.submit(context, submission)).outcome).toBe("unknown");
});

test("reads a missing task from the body of an HTTP 200 reply", async () => {
	const body = {
		code: 404,
		error: { message: "Task not found", type: "resource_not_found_error" },
	};
	const { context } = connect(() => answer({ source: "", status: 200, body }));
	expect(await poyo.status(context, "generate", task)).toEqual({ state: "missing" });
});

test("lists every file and leaves out entries that are not files", async () => {
	const context = finished({
		files: [
			{ file_url: "https://files.example/1.png", file_type: "image", file_name: "one.png" },
			{ voice_id: "abc" },
			{ file_url: "https://files.example/2.glb", file_type: "3d", label: "model_glb" },
		],
	});
	expect(await poyo.status(context, "generate", task)).toMatchObject({
		files: [
			{ url: "https://files.example/1.png", name: "one.png" },
			{ url: "https://files.example/2.glb", name: "model_glb" },
		],
	});
});

test("finishes without files when the result is text", async () => {
	expect(await poyo.status(finished({ files: [] }), "generate", task)).toMatchObject({
		state: "finished",
		files: [],
	});
	await expect(poyo.status(finished({ files: "none" }), "generate", task)).rejects.toMatchObject({
		reason: "unavailable",
	});
});

test("reads when an uploaded file is deleted", async () => {
	const { context } = connect(() => answer(replies.uploaded));
	const size = replies.uploaded.body.data.file_size;
	const stream = () => new Blob([new Uint8Array(size)]).stream();
	expect(await poyo.upload?.(context, { name: "a.png", type: "image/png", size, stream })).toEqual({
		url: replies.uploaded.body.data.file_url,
		expiresAt: new Date("2026-01-01T13:09:04.731Z"),
	});
});

test("reads the balance", async () => {
	const { context } = connect(() => answer(replies.keyAccepted));
	expect(await poyo.balance?.(context)).toEqual({ amount: 17276, currency: "credits" });
});
