import { expect, test } from "bun:test";
import type { ModelSpec } from "#lib/core/model.ts";
import { reel, reserved, sketch } from "#lib/core/models.fixture.ts";
import { validate } from "#lib/core/validate.ts";
import type { Attachment } from "./attachments.ts";
import type { Sending, Validator } from "./composer.svelte.ts";
import "./runes.fixture.ts";

const { Composer } = await import("./composer.svelte.ts");
const { PromptReview } = await import("./prompt-review.svelte.ts");
const { boundDraft } = await import("./props.fixture.svelte.ts");

const requires: Validator = (schema, value) =>
	(schema.required ?? [])
		.filter((name) => !Object.hasOwn(value as object, name))
		.map((name) => ({ path: [name], message: "is required" }));

function setUp({
	models = [sketch, reel],
	validate = requires,
	bound = boundDraft(),
}: {
	models?: ModelSpec[];
	validate?: Validator;
	/** Of an earlier page, whose draft goes on here. */
	bound?: ReturnType<typeof boundDraft>;
} = {}) {
	const sent: Sending[] = [];
	const attached: Attachment[] = [];
	const detached: string[] = [];
	const review = new PromptReview(() => Promise.reject(new Error("Nothing is asked here.")));
	const composer = new Composer(
		() => ({
			models,
			providers: [{ id: "north", name: "North", reservedFields: reserved, connected: true }],
			validate,
			estimate: () => ({ known: false, text: "" }),
			onsend: (sending) => sent.push(sending),
			onattach: (attachment) => attached.push(attachment),
			ondetach: (id) => detached.push(id),
			onretry: () => {},
			review,
			onenhancerchange: async () => {},
		}),
		bound,
	);
	return { composer, bound, sent, attached, detached };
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

test("half-finished JSON is still there after another page, until another model is chosen", () => {
	const first = setUp();
	first.composer.chooseModel(sketch);
	first.composer.editJson('{"prompt": "br');
	const { composer } = setUp({ bound: first.bound });
	expect(composer.jsonText).toBe('{"prompt": "br');
	expect(composer.jsonError).toBeString();
	composer.change({ prompt: "from the form" });
	expect(composer.jsonText).toBe('{"prompt": "br');
	composer.chooseModel(reel);
	expect(composer.jsonError).toBeUndefined();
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

const short: ModelSpec = {
	...sketch,
	id: "short-1",
	title: "Short 1",
	input: {
		type: "object",
		required: ["prompt"],
		properties: {
			prompt: { type: "string", maxLength: 5 },
			n: { type: "integer", title: "Count", maximum: 1 },
			image_urls: { type: "array", items: { type: "string", format: "uri" }, maxItems: 1 },
		},
	},
};

test("a prompt over the next model's limit goes along, with the warning, and is sent", () => {
	const { composer, sent } = setUp({ models: [sketch, short], validate });
	composer.chooseModel(sketch);
	composer.change({ prompt: "A harbor at dawn" });
	composer.chooseModel(short);
	expect(composer.warnings).toEqual(["Prompt must have at most 5 characters."]);
	expect(composer.leftOut).toEqual([]);
	composer.send();
	expect(sent[0]?.input).toEqual({ prompt: "A harbor at dawn" });
});

test("what a model does not take is named, and returns also after another page", () => {
	const first = setUp({ models: [sketch, short, reel], validate });
	const { composer, attached, detached } = first;
	composer.chooseModel(sketch);
	composer.change({ prompt: "p", n: 3, quality: "2" });
	composer.addFiles([picture("a.png"), picture("b.png")]);
	const [a, b] = attached.map(({ id }) => id);
	composer.chooseModel(short);
	expect(composer.request).toEqual({ prompt: "p", image_urls: [a] });
	expect(composer.leftOut).toEqual(["Count", "Quality", "b.png"]);
	composer.chooseModel(reel);

	const later = setUp({ models: [sketch, short, reel], validate, bound: first.bound });
	later.composer.chooseModel(sketch);
	expect(later.composer.request).toEqual({ prompt: "p", n: 3, quality: "2", image_urls: [a, b] });
	expect(later.composer.leftOut).toEqual([]);
	expect([...detached, ...later.detached]).toEqual([]);
});

test("an edit replaces what was left out, but no file the user still has", () => {
	const { composer, attached, detached } = setUp({ models: [sketch, short], validate });
	composer.chooseModel(sketch);
	composer.change({ prompt: "p", n: 3 });
	composer.addFiles([picture("a.png"), picture("b.png")]);
	const [a, b] = attached.map(({ id }) => id as string);
	composer.chooseModel(short);
	const id = composer.attach(picture("c.png"), "image");
	composer.change({ prompt: "p", n: 1, image_urls: [id] });
	expect(detached).toEqual([a as string]);
	expect(composer.leftOut).toEqual(["b.png"]);
	composer.chooseModel(sketch);
	expect(composer.request).toEqual({ prompt: "p", n: 1, image_urls: [id, b] });
});

test("only text that the user wrote marks a draft as written", () => {
	const { composer } = setUp({ models: [sketch, reel] });
	composer.chooseModel(reel);
	composer.change({ ...composer.draft.values, sound: true, canvas: "wide" });
	expect(composer.draft.written).toBe(false);
	composer.change({ ...composer.draft.values, shots: [{ prompt: "Waves" }] });
	expect(composer.draft.written).toBe(true);
	composer.chooseModel(sketch);
	expect(composer.leftOut).toContain("Shots");
	expect(composer.draft.written).toBe(true);
	composer.change({ size: "16:9" });
	composer.chooseModel(reel);
	composer.change({});
	expect(composer.draft.written).toBe(false);
});

test("a file without a free slot is not uploaded", () => {
	const { composer, attached } = setUp();
	composer.chooseModel(sketch);
	composer.addFiles([new File(["x"], "song.mp3", { type: "audio/mpeg" }), picture("a.png")]);
	expect(attached.map(({ name }) => name)).toEqual(["a.png"]);
	expect(composer.fileNotice).toContain("song.mp3");
});
