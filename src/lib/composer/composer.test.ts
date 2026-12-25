import { expect, test } from "bun:test";
import type { Attachment } from "./attachments.ts";
import type { Sending, Validator } from "./composer.svelte.ts";
import { reel, reserved, sketch } from "./models.fixture.ts";
import "./runes.fixture.ts";

const { Composer } = await import("./composer.svelte.ts");
const { boundProps } = await import("./props.fixture.svelte.ts");

const requires: Validator = (schema, value) =>
	(schema.required ?? [])
		.filter((name) => !Object.hasOwn(value as object, name))
		.map((name) => ({ path: [name], message: "is required" }));

function setUp() {
	const sent: Sending[] = [];
	const attached: Attachment[] = [];
	const detached: string[] = [];
	const composer = new Composer(
		boundProps({
			models: [sketch, reel],
			providers: [{ id: "north", name: "North", reservedFields: reserved, connected: true }],
			validate: requires,
			estimate: () => ({ known: false, text: "" }),
			onsend: (sending) => sent.push(sending),
			onattach: (attachment) => attached.push(attachment),
			ondetach: (id) => detached.push(id),
			onretry: () => {},
		}),
	);
	return { composer, sent, attached, detached };
}
const picture = (name: string) => new File(["x"], name, { type: "image/png" });

test("each send hands over its own copy and leaves the draft as it is", () => {
	const { composer, sent } = setUp();
	composer.send();
	expect(sent).toEqual([]);

	composer.chooseModel(sketch);
	composer.change({ prompt: "one" });
	composer.addFiles([picture("a.png")]);
	composer.send();
	composer.send();
	composer.setJobs("3");
	composer.change({ ...composer.draft.values, prompt: "two" });
	composer.send();

	expect(new Set(sent.map((sending) => sending.sendId)).size).toBe(3);
	expect(sent.map(({ input, jobs }) => [input.prompt, jobs])).toEqual([
		["one", 1],
		["one", 1],
		["two", 3],
	]);
	expect(sent[0]?.input).not.toBe(sent[1]?.input as never);
	expect(sent[2]?.attachments.map(({ name }) => name)).toEqual(["a.png"]);
	expect(composer.draft.values.prompt).toBe("two");
	expect(composer.requested).toBe(5);
});

test("a wrong number of jobs sends one", () => {
	const { composer, sent } = setUp();
	composer.chooseModel(sketch);
	for (const text of ["", "0", "1.5", "21"]) {
		composer.setJobs(text);
		composer.send();
	}
	expect(sent.map(({ jobs }) => jobs)).toEqual([1, 1, 1, 1]);
});

test("a request with problems warns and is still sent", () => {
	const { composer, sent } = setUp();
	composer.chooseModel(sketch);
	expect(composer.warnings).toEqual(["Prompt is required."]);
	composer.send();
	expect(sent).toHaveLength(1);
});

test("broken or reserved JSON never touches the form", () => {
	const { composer } = setUp();
	composer.chooseModel(sketch);
	composer.change({ prompt: "kept" });
	for (const text of ['{"prompt": "br', "[]", '{"prompt":"x","callback_url":"y"}']) {
		composer.editJson(text);
		expect(composer.jsonError).toBeString();
		expect(composer.jsonText).toBe(text);
		expect(composer.request).toEqual({ prompt: "kept" });
	}
	composer.resetJson();
	expect(JSON.parse(composer.jsonText)).toEqual({ prompt: "kept" });
	composer.editJson('{"prompt":"x","unlisted":{"a":1}}');
	expect(composer.jsonError).toBeUndefined();
	expect(composer.request).toEqual({ prompt: "x", unlisted: { a: 1 } });
});

test("a file moves with the model and is let go once it is removed", () => {
	const { composer, attached, detached } = setUp();
	composer.chooseModel(sketch);
	composer.addFiles([picture("a.png")]);
	const id = attached[0]?.id;
	composer.chooseModel(reel);
	expect(composer.draft.values.start_image_url).toBe(id);
	expect(detached).toEqual([]);

	const { start_image_url: _, ...rest } = composer.draft.values;
	composer.change(rest);
	expect(detached).toEqual([id as string]);
	composer.chooseModel(sketch);
	expect(composer.request).toEqual({});
});

test("a value returns with the model that takes it", () => {
	const { composer } = setUp();
	composer.chooseModel(sketch);
	composer.change({ prompt: "p", quality: "2" });
	composer.chooseModel(reel);
	expect(composer.request).not.toHaveProperty("quality");
	composer.chooseModel(sketch);
	expect(composer.request).toEqual({ prompt: "p", quality: "2" });
});

test("a file without a free slot is not uploaded", () => {
	const { composer, attached } = setUp();
	composer.chooseModel(sketch);
	composer.addFiles([new File(["x"], "song.mp3", { type: "audio/mpeg" }), picture("a.png")]);
	expect(attached.map(({ name }) => name)).toEqual(["a.png"]);
	expect(composer.fileNotice).toContain("song.mp3");
});
