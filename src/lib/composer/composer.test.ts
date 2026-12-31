import { expect, test } from "bun:test";
import { newAttachmentId } from "#lib/core/attachment.ts";
import { estimate } from "#lib/core/estimate.ts";
import type { ModelSpec } from "#lib/core/model.ts";
import { reel, reserved, sketch } from "#lib/core/models.fixture.ts";
import { validate } from "#lib/core/validate.ts";
import type { Attachment } from "./attachments.ts";
import type { ComposerProps, Sending } from "./composer.svelte.ts";
import "./runes.fixture.ts";

const { Composer } = await import("./composer.svelte.ts");
const { PromptReview } = await import("./prompt-review.svelte.ts");
const { boundDraft } = await import("./props.fixture.svelte.ts");

function setUp({
	models = [sketch, reel],
	bound = boundDraft(),
	estimate = () => ({ known: false, text: "" }),
}: {
	models?: ModelSpec[];
	estimate?: ComposerProps["estimate"];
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
			estimate,
			onprogress: () => {},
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
	composer.change({ prompt: "p", n: 9 });
	expect(composer.warnings).toEqual(["Count must be at most 4."]);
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
	const { composer, sent } = setUp({ models: [sketch, short] });
	composer.chooseModel(sketch);
	composer.change({ prompt: "A harbor at dawn" });
	composer.chooseModel(short);
	expect(composer.warnings).toEqual(["Prompt must have at most 5 characters."]);
	expect(composer.leftOut).toEqual([]);
	composer.send();
	expect(sent[0]?.input).toEqual({ prompt: "A harbor at dawn" });
});

test("what a model does not take is named, and returns also after another page", () => {
	const first = setUp({ models: [sketch, short, reel] });
	const { composer, attached, detached } = first;
	composer.chooseModel(sketch);
	composer.change({ prompt: "p", n: 3, quality: "2" });
	composer.addFiles([picture("a.png"), picture("b.png")]);
	const [a, b] = attached.map(({ id }) => id);
	composer.chooseModel(short);
	expect(composer.request).toEqual({ prompt: "p", image_urls: [a] });
	expect(composer.leftOut).toEqual(["Count", "Quality"]);
	expect(composer.waiting.map(({ name }) => name)).toEqual(["b.png"]);
	composer.chooseModel(reel);

	const later = setUp({ models: [sketch, short, reel], bound: first.bound });
	later.composer.chooseModel(sketch);
	expect(later.composer.request).toEqual({ prompt: "p", n: 3, quality: "2", image_urls: [a, b] });
	expect([...later.composer.leftOut, ...later.composer.waiting]).toEqual([]);
	expect([...detached, ...later.detached]).toEqual([]);
});

test("an edit replaces what was left out, but no file the user still has", () => {
	const { composer, attached, detached } = setUp({ models: [sketch, short] });
	composer.chooseModel(sketch);
	composer.change({ prompt: "p", n: 3 });
	composer.addFiles([picture("a.png"), picture("b.png")]);
	const [a, b] = attached.map(({ id }) => id as string);
	composer.chooseModel(short);
	const id = composer.attach(picture("c.png"), "image");
	composer.change({ prompt: "p", n: 1, image_urls: [id] });
	expect(detached).toEqual([a as string]);
	expect(composer.waiting.map(({ name }) => name)).toEqual(["b.png"]);
	composer.chooseModel(sketch);
	expect(composer.request).toEqual({ prompt: "p", n: 1, image_urls: [id, b] });
});

test("what is missing is asked for, and only a send without it makes that a warning", () => {
	const { composer, sent } = setUp();
	const needed = () => composer.needed.map((places) => places.map(({ label }) => label).join("/"));
	composer.chooseModel(reel);
	expect([needed(), composer.warnings]).toEqual([["Prompt/Shots"], []]);
	composer.change({ ...composer.draft.values, duration: 11, shots: [{}] });
	expect(needed()).toEqual(["Shots 1 › Prompt"]);
	expect(composer.warnings).toEqual(["Duration must be at most 10."]);
	expect(composer.sentLacking).toBe(false);
	composer.send();
	expect([sent.length, composer.sentLacking]).toEqual([1, true]);
	composer.change({ ...composer.draft.values, shots: [{ prompt: "Waves" }] });
	composer.change({ ...composer.draft.values, shots: undefined });
	expect([needed(), composer.sentLacking]).toEqual([["Prompt/Shots"], false]);
});

test("a rule between options uses their labels", () => {
	const { composer } = setUp();
	composer.chooseModel(reel);
	composer.change({ ...composer.draft.values, prompt: "p", shots: [{ prompt: "Waves" }] });
	expect(composer.warnings).toContain("This request must not include Shots and Prompt together.");
});

test("help does not open by repeating its label", () => {
	const { composer } = setUp();
	const help = (text: string) => composer.helpText(text, "Size");
	expect(["Size", "size.", "Size:\n- 1K", "Size. In pixels.", "Size of it"].map(help)).toEqual([
		undefined,
		undefined,
		"- 1K",
		"In pixels.",
		"Size of it",
	]);
});

test("a rule inside an entry names the other option once", () => {
	const input = {
		type: "object",
		properties: {
			shots: {
				type: "array",
				items: {
					type: "object",
					properties: { start_time: { type: "string" }, end_time: { type: "string" } },
					not: { required: ["start_time", "end_time"] },
				},
			},
		},
	} as const;
	const cut = { ...sketch, id: "cut-1", input } as unknown as ModelSpec;
	const { composer } = setUp({ models: [cut] });
	composer.chooseModel(cut);
	composer.change({ shots: [{ start_time: "0", end_time: "1" }] });
	expect(composer.warnings).toEqual(["Shots 1 must not include Start time and End time together."]);
});

test("the price line says when it only waits for a clip to be read", async () => {
	const player = { duration: Number.NaN, removeAttribute() {}, load() {} } as {
		duration: number;
		onloadedmetadata?: () => void;
	};
	const { document } = globalThis;
	Object.assign(globalThis, { document: { createElement: () => player } });
	try {
		const input = {
			type: "object",
			properties: { video_url: { type: "string", format: "uri" } },
		} as const;
		const rule = { kind: "quantity", name: "seconds", paths: [["video_url"]] } as const;
		const price = { currency: "credits", rule, basis: "exact", text: "", readAt: "" } as const;
		const clip = { ...sketch, id: "clip-1", input, price } as unknown as ModelSpec;
		const { composer } = setUp({ models: [clip], estimate });
		composer.chooseModel(clip);
		composer.addFiles([new File(["x"], "a.mp4", { type: "video/mp4" })]);
		expect(composer.priceLine.text).toBe("Reading the clip’s length…");
		player.duration = 4;
		player.onloadedmetadata?.();
		await Bun.sleep(0);
		expect(composer.priceLine.text).toBe("4 credits");
	} finally {
		Object.assign(globalThis, { document });
	}
});

test("the price line names what the price waits for", () => {
	const field = (name: string) => ({ kind: "field", path: [name] }) as const;
	const price = {
		currency: "credits",
		rule: { kind: "product", of: [field("duration"), field("speed")] },
		basis: "exact",
		text: "",
		readAt: "",
	} as const;
	const input = {
		type: "object",
		properties: {
			duration: { type: "integer", minimum: 1, maximum: 5 },
			speed: { type: "integer", title: "Tempo", enum: [1, 2] },
		},
	} as const;
	const timed = { ...sketch, id: "timed-1", input, price } as unknown as ModelSpec;
	const { composer } = setUp({ models: [timed, sketch], estimate });
	composer.chooseModel(timed);
	expect(composer.priceLine.text).toBe("Set Duration and Tempo to see the price");
	composer.change({ duration: 3 });
	expect(composer.priceLine.text).toBe("Set Tempo to see the price");
	composer.change({ duration: 9 });
	expect(composer.priceLine.text).toBe("Price unknown");
	composer.change({ duration: 3, speed: 2 });
	expect(composer.priceLine.text).toBe("6 credits");
	composer.chooseModel(sketch);
	expect(composer.priceLine.text).toBe("Price unknown");
});

test("a file without a free slot is not uploaded", () => {
	const { composer, attached } = setUp();
	composer.chooseModel(sketch);
	composer.addFiles([new File(["x"], "song.mp3", { type: "audio/mpeg" }), picture("a.png")]);
	expect(attached.map(({ name }) => name)).toEqual(["a.png"]);
	expect(composer.fileNotice).toContain("song.mp3");
});

/** A file as it is added outside the form. */
const arrive = (bound: ReturnType<typeof boundDraft>, name: string, kind: "image" | "video") => {
	const id = newAttachmentId();
	const { draft } = bound;
	bound.draft = {
		...draft,
		attachments: [...draft.attachments, { id, name, kind }],
		arrived: [...(draft.arrived ?? []), id],
	};
	return id;
};

test("the price line also waits for a clip from Gallery", () => {
	const input = {
		type: "object",
		properties: { video_url: { type: "string", format: "uri" } },
	} as const;
	const rule = { kind: "quantity", name: "seconds", paths: [["video_url"]] } as const;
	const price = { currency: "credits", rule, basis: "exact", text: "", readAt: "" } as const;
	const model = { ...sketch, id: "clip-1", input, price } as unknown as ModelSpec;
	const { composer, bound } = setUp({ models: [model], estimate });
	composer.chooseModel(model);
	arrive(bound, "a.webm", "video");
	composer.settle();
	const measured = (seconds?: number) => {
		const saved = { id: "a", type: "video/webm", size: 1 };
		const attachments = bound.draft.attachments.map((held) => ({ ...held, saved, seconds }));
		bound.draft = { ...bound.draft, attachments };
	};
	measured();
	expect(composer.priceLine.text).toBe("Reading the clip’s length…");
	measured(0);
	expect(composer.priceLine.waits).toBeUndefined();
	measured(4);
	expect(composer.estimate).toMatchObject({ known: true, amount: 4 });
});

test("a file added outside the form takes a free place and nothing else changes", () => {
	const { composer, bound, sent } = setUp();
	composer.chooseModel(sketch);
	composer.change({ prompt: "p" });
	composer.addFiles([picture("a.png")]);
	const own = composer.draft.attachments[0]?.id;
	const id = arrive(bound, "b.png", "image");
	expect(composer.settle()).toBe(id);
	expect(composer.request).toEqual({ prompt: "p", image_urls: [own, id] });
	expect([composer.waiting, composer.draft.arrived]).toEqual([[], undefined]);
	// Asked for once more, it is there already.
	bound.draft = { ...bound.draft, arrived: [id] };
	expect(composer.settle()).toBe(id);
	expect(composer.request).toEqual({ prompt: "p", image_urls: [own, id] });
	expect(composer.waiting).toEqual([]);
	expect(sent).toEqual([]);
});

test("a file added outside the form waits for a model, or for a place, and replaces nothing", () => {
	const { composer, bound, detached } = setUp({ models: [sketch, short] });
	const a = arrive(bound, "a.png", "image");
	composer.settle();
	expect(composer.waiting).toMatchObject([{ id: a }]);
	composer.chooseModel(short);
	expect(composer.request).toEqual({ image_urls: [a] });

	const b = arrive(bound, "b.png", "image");
	const c = arrive(bound, "c.mp4", "video");
	composer.settle();
	expect(composer.request).toEqual({ image_urls: [a] });
	expect(composer.waiting.map(({ id }) => [id, composer.fits(id)])).toEqual([
		[b, false],
		[c, false],
	]);
	composer.removeWaiting(c);
	expect(detached).toEqual([c]);
	composer.change({});
	expect(composer.request).toEqual({});
	expect(composer.fits(b)).toBe(true);
	composer.useWaiting(b);
	expect(composer.request).toEqual({ image_urls: [b] });
	expect(composer.waiting).toEqual([]);
	composer.change({});
	expect(detached).toEqual([c, a, b]);
	expect(composer.draft.attachments).toEqual([]);
});

test("edited JSON never costs a file that was added meanwhile", () => {
	const { composer, bound, detached } = setUp();
	composer.chooseModel(sketch);
	composer.editJson('{"prompt": "p"');
	const a = arrive(bound, "a.png", "image");
	composer.settle();
	expect(composer.request).not.toHaveProperty("image_urls");
	composer.editJson('{"prompt": "p"}');
	expect(composer.waiting).toMatchObject([{ id: a }]);
	composer.useWaiting(a);
	expect(composer.request).toEqual({ prompt: "p", image_urls: [a] });

	// Not a list, as the form would write it.
	composer.editJson(`{"image_urls": "${a}"}`);
	const b = arrive(bound, "b.png", "image");
	composer.settle();
	expect(composer.request).toEqual({ image_urls: a });
	expect(composer.waiting).toMatchObject([{ id: b }]);
	expect(detached).toEqual([]);
});

test("a file that waits does not count as what the request still needs", () => {
	const input = {
		type: "object",
		required: ["image_url"],
		properties: { image_url: { type: "string", format: "uri" } },
	} as const;
	const model = { ...sketch, id: "one-1", input } as unknown as ModelSpec;
	const { composer, bound } = setUp({ models: [model] });
	const lacking = () => composer.needed.flat().map(({ label }) => label);
	composer.chooseModel(model);
	arrive(bound, "a.webm", "video");
	composer.settle();
	expect(composer.waiting).toHaveLength(1);
	expect(lacking()).toEqual(["Image"]);
	arrive(bound, "b.png", "image");
	composer.settle();
	expect(lacking()).toEqual([]);
});
