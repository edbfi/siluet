import { expect, test } from "bun:test";
import type { JsonObject } from "../../src/lib/core/json";
import { check } from "../check";
import { merge } from "../compare";
import { FinalError } from "../get";
import type { Corrections } from "../source";
import { openApi } from "./openapi";

const docs = "https://docs.example.com";
const source = {
	index: `${docs}/index.txt`,
	pages: `${docs}/models/`,
	specs: `${docs}/specs/`,
};
const operations = {
	"image.generate": { route: "POST /v1/images/generations/async", output: "image" },
	"video.generate": { route: "POST /v1/video/generations", output: "video" },
} as const;
const readAt = "2030-01-01T00:00:00Z";
const address = (name: string) => `${source.specs}${name}.json`;

type Description = { route?: string; example?: JsonObject; schema?: JsonObject };

const describeModel = (id: string, { route, example = {}, schema = {} }: Description = {}) =>
	JSON.stringify({
		info: { title: `${id} API`, description: `About ${id}.` },
		paths: {
			[route ?? "/v1/images/generations/async"]: {
				post: {
					requestBody: {
						content: {
							"application/json": {
								example: { model: id, ...example },
								schema: {
									type: "object",
									required: ["model", "prompt"],
									properties: {
										model: { type: "string", enum: [id] },
										prompt: { type: "string", description: "What to make" },
										size: { type: "string", enum: ["1k", "2k"] },
									},
									...schema,
								},
							},
						},
					},
				},
			},
			"/v1/tasks/{task_id}": { get: {} },
		},
	});

type Site = {
	/** Descriptions by page name. An error is thrown instead of an answer. */
	specs: Record<string, string | Error>;
	linked?: string[];
	described?: string[];
	corrections?: Corrections;
};

async function read({ specs, linked = Object.keys(specs), described = [], ...site }: Site) {
	const asked: string[] = [];
	const files: Record<string, string | Error> = {
		[source.index]: [
			`- [Errors](${docs}/errors.md)`,
			...linked.map((name) => `- [${name}](${source.pages}${name}.md)`),
		].join("\n"),
		...Object.fromEntries(Object.entries(specs).map(([name, spec]) => [address(name), spec])),
	};
	const get = async (url: string) => {
		asked.push(url);
		const file = files[url] ?? new FinalError("HTTP 404", 404);
		if (file instanceof Error) throw file;
		return file;
	};
	const { corrections = {} } = site;
	const reading = await openApi(source)({
		...{ provider: "demo", operations, corrections, get, readAt },
		described: new Set(described.map(address)),
	});
	return { ...reading, asked, ids: reading.drafts.map(({ key }) => key.id) };
}

/** What the next catalog holds if the last one had these models. */
async function rebuild(names: string[], site: Site) {
	const before = await read({
		specs: Object.fromEntries(names.map((name) => [name, describeModel(`maker/${name}`)])),
	});
	const last = before.drafts.flatMap(({ spec }) => spec ?? []);
	const reading = await read({ described: names, ...site });
	const { models, withdrawn } = merge(last, await check(reading, {}), reading);
	return {
		models: models.map(({ id }) => id),
		flagged: models.filter((spec) => spec.possiblyWithdrawn).map(({ id }) => id),
		withdrawn: withdrawn.map(({ id }) => id),
	};
}

test("reads an image and a video model without the driver's own field", async () => {
	const { drafts, notes, unread } = await read({
		specs: {
			ink: describeModel("maker/ink", { example: { prompt: "A cat", size: "1k" } }),
			clip: describeModel("maker/clip", { route: "/v1/video/generations" }),
		},
	});
	expect(drafts.map(({ key }) => key)).toEqual([
		{ provider: "demo", operation: "image.generate", id: "maker/ink" },
		{ provider: "demo", operation: "video.generate", id: "maker/clip" },
	]);
	expect(drafts[0]?.spec).toMatchObject({
		title: "maker/ink",
		description: "About maker/ink.",
		output: "image",
		examples: [{ prompt: "A cat", size: "1k" }],
		source: { url: address("ink"), readAt },
	});
	expect(drafts[0]?.spec?.input).toEqual({
		type: "object",
		required: ["prompt"],
		properties: {
			prompt: { type: "string", description: "What to make" },
			size: { type: "string", enum: ["1k", "2k"] },
		},
	});
	expect(drafts[0]?.evidence.map(({ path, quote }) => [path, quote])).toEqual([
		[[], "maker/ink"],
		[["prompt"], "What to make"],
		[["size"], '{"type":"string","enum":["1k","2k"]}'],
	]);
	expect(drafts[1]?.spec).toMatchObject({ output: "video", examples: [] });
	expect([notes, unread]).toEqual([[], []]);
});

test("asks only for linked pages, and counts those that the driver has no request for", async () => {
	const chat = { route: "/v1/chat/completions" };
	const { ids, notes, asked, unread, leftOut } = await read({
		specs: {
			ink: describeModel("maker/ink"),
			retired: describeModel("maker/retired"),
			chat: describeModel("maker/chat", chat),
			talk: describeModel("maker/talk", chat),
		},
		linked: ["ink", "chat", "talk", "samples"],
	});
	expect(ids).toEqual(["maker/ink"]);
	expect([...(leftOut ?? [])]).toEqual(["maker/chat", "maker/talk"]);
	expect(asked).not.toContain(address("retired"));
	expect(notes).toEqual([
		{
			about: "route",
			subject: "POST /v1/chat/completions",
			text: "Linked pages left out for this unknown route: 2.",
		},
		{
			about: "page",
			subject: source.index,
			text: `Links pages without a description: ${address("samples")}`,
		},
	]);
	expect(unread).toEqual([]);
});

test("says nothing about a route that was left out on purpose", async () => {
	const { notes, unread } = await read({
		specs: { chat: describeModel("maker/chat", { route: "/v1/chat" }) },
		described: ["chat"],
		corrections: { exclude: { "POST /v1/chat": "It returns text." } },
	});
	expect([notes, unread]).toEqual([[], []]);
});

test("leaves out an example with a placeholder anywhere inside it", async () => {
	const { drafts, notes } = await read({
		specs: {
			ink: describeModel("maker/ink", {
				example: { size: "1k", parts: [{ image: "example_value" }] },
			}),
		},
	});
	expect(drafts[0]?.spec?.examples).toEqual([]);
	expect(JSON.stringify(drafts)).not.toContain("example_value");
	expect(notes.map(({ text }) => text)).toEqual([
		"Examples left out for their placeholder values: 1.",
	]);
});

test("keeps the last version of what cannot be read, and reads the others", async () => {
	const specs = {
		ink: describeModel("maker/ink"),
		lost: new Error("no answer"),
		gone: new FinalError("HTTP 404", 404),
		cut: "{",
		vague: describeModel("maker/vague", { schema: { properties: { prompt: {} } } }),
		odd: describeModel("maker/odd", { schema: { $ref: "#/elsewhere" } }),
		moved: describeModel("maker/moved", { route: "/v2/images" }),
		oil: describeModel("maker/oil"),
	};
	const names = Object.keys(specs);
	const { drafts, unread, notes } = await read({ specs, described: names });
	expect(drafts.filter(({ spec }) => spec).map(({ key }) => key.id)).toEqual([
		"maker/ink",
		"maker/oil",
	]);
	expect(drafts.filter(({ spec }) => !spec).map(({ key }) => key.id)).toEqual(["maker/odd"]);
	expect(unread).toEqual(["lost", "gone", "cut", "vague", "moved"].map(address));
	expect(notes.filter(({ urgent }) => urgent)).toHaveLength(6);

	const all = names.map((name) => `maker/${name}`).sort();
	expect(await rebuild(names, { specs })).toEqual({ models: all, flagged: [], withdrawn: [] });
});

test("fails without a readable index", async () => {
	await expect(read({ specs: {} })).rejects.toThrow("lists no pages");
});
