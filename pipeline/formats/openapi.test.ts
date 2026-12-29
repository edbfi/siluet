import { afterEach, beforeEach, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import type { JsonObject } from "../../src/lib/core/json";
import { check } from "../check";
import { compare } from "../compare";
import { FinalError } from "../get";
import * as prices from "../prices/tiers";
import { read as readSource } from "../read";
import type { Corrections, OpenApiSource, Source } from "../source";

const docs = "https://docs.example.com";
const source: Source & OpenApiSource = {
	provider: "demo",
	hosts: ["docs.example.com"],
	format: "openapi",
	index: `${docs}/index.txt`,
	pages: `${docs}/models/`,
	specs: `${docs}/specs/`,
	prices: `${docs}/pricing`,
	operations: {
		"image.generate": { route: "POST /v1/images/generations/async", output: "image" },
		"video.generate": { route: "POST /v1/video/generations", output: "video" },
	},
};
const readAt = "2030-01-01T00:00:00Z";
const address = (name: string) => `${source.specs}${name}.json`;

// The scripted price page is a JSON object with a price for each model ID.
beforeEach(() => {
	spyOn(prices, "readTiers").mockImplementation(
		(page) =>
			new Map(
				Object.entries(JSON.parse(page)).map(([id, text]) => [
					id,
					text === "broken" ? new Error("Its row is broken.") : { text: [`${text}`], rows: [] },
				]),
			),
	);
	spyOn(prices, "tierPrice").mockImplementation(({ text: [text = ""] }) => ({
		price: { currency: "USD", basis: "list", text, readAt },
		...(text === "odd" ? { problem: "Its tiers are unclear.", needsReview: true } : {}),
	}));
});
afterEach(() => {
	mock.restore();
	setSystemTime();
});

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
	/** How long each answer takes. */
	delayMs?: number;
	/** Descriptions by page name. An error is thrown instead of an answer. */
	specs: Record<string, string | Error>;
	linked?: string[];
	prices?: Record<string, string> | Error;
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
		[source.prices]:
			site.prices instanceof Error
				? site.prices
				: JSON.stringify(
						site.prices ?? Object.fromEntries(linked.map((name) => [`maker/${name}`, "$1"])),
					),
		...Object.fromEntries(Object.entries(specs).map(([name, spec]) => [address(name), spec])),
	};
	const get = async (url: string) => {
		asked.push(url);
		if (site.delayMs) setSystemTime(Date.now() + site.delayMs);
		const file = files[url] ?? new FinalError("HTTP 404", 404);
		if (file instanceof Error) throw file;
		return file;
	};
	const { corrections = {} } = site;
	const seen = new Set(described.map(address));
	const reading = await readSource(source, corrections, get, readAt, seen);
	return { ...reading, asked, ids: reading.drafts.map(({ key }) => key.id) };
}

/** What the next catalog holds if the last one had these models. */
async function rebuild(names: string[], site: Site) {
	const before = await read({
		specs: Object.fromEntries(names.map((name) => [name, describeModel(`maker/${name}`)])),
	});
	const last = before.drafts.flatMap(({ spec }) => spec ?? []);
	const reading = await read({ described: names, ...site });
	const { models, changes } = compare(last, await check(reading, {}), reading);
	return {
		models: models.map(({ id }) => id),
		flagged: models.filter((spec) => spec.possiblyWithdrawn).map(({ id }) => id),
		withdrawn: changes.withdrawn.map(({ id }) => id),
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
		price: { text: "$1" },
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
	const { ids, notes, asked, unread } = await read({
		specs: {
			ink: describeModel("maker/ink"),
			retired: describeModel("maker/retired"),
			chat: describeModel("maker/chat", chat),
			talk: describeModel("maker/talk", chat),
		},
		linked: ["ink", "chat", "talk", "samples"],
		prices: { "maker/ink": "$1" },
	});
	expect(ids).toEqual(["maker/ink"]);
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
		prices: {},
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

test("leaves the rest of a slow site for another day", async () => {
	const names = ["a", "b", "c", "d", "e"];
	const { ids, unread } = await read({
		specs: Object.fromEntries(names.map((name) => [name, describeModel(`maker/${name}`)])),
		delayMs: 3 * 60_000,
	});
	expect(ids).toEqual(["maker/a", "maker/b", "maker/c"]);
	expect(unread).toEqual(["d", "e"].map(address));
});

test("fails without a readable index", async () => {
	await expect(read({ specs: {} })).rejects.toThrow("lists no pages");
});

test("keeps the last price of what cannot be read, on the page or in one row", async () => {
	const specs = { ink: describeModel("maker/ink"), oil: describeModel("maker/oil") };
	const prices = async (site: Site["prices"]) => {
		const { drafts, notes } = await read({ specs, prices: site });
		return { found: drafts.map((it) => it.isPriceUnread ?? it.spec?.price?.text), notes };
	};
	expect(await prices(new Error("no answer"))).toEqual({
		found: [true, true],
		notes: [{ about: "price", subject: source.prices, text: "no answer", urgent: true }],
	});
	expect(await prices({ "maker/ink": "broken", "maker/oil": "$1" })).toEqual({
		found: [true, "$1"],
		notes: [{ about: "price", subject: "maker/ink", text: "Its row is broken.", urgent: true }],
	});
});

test("reports a price that needs a look, and a model on only one of the two pages", async () => {
	const { drafts, notes } = await read({
		specs: { ink: describeModel("maker/ink"), oil: describeModel("maker/oil") },
		prices: { "maker/ink": "odd", "maker/new": "$2" },
	});
	expect(notes).toEqual([
		{ about: "price", subject: "maker/ink", text: "Its tiers are unclear.", urgent: true },
		{ about: "price", subject: "maker/oil", text: "The price page does not list it." },
		{
			about: "model",
			subject: "maker/new",
			text: "It has a price but no readable page describes it.",
		},
	]);
	expect(drafts[1]?.spec?.possiblyWithdrawn).toBe(true);
	expect(drafts[1]?.hasNoPrice).toBeUndefined();
});

test("withdraws a model only when the index and the price page both dropped it", async () => {
	const specs = { ink: describeModel("maker/ink") };
	const both = ["maker/ink", "maker/oil"];
	expect(await rebuild(["ink", "oil"], { specs })).toEqual({
		models: ["maker/ink"],
		flagged: [],
		withdrawn: ["maker/oil"],
	});
	expect(
		await rebuild(["ink", "oil"], { specs, prices: { "maker/ink": "$1", "maker/oil": "$1" } }),
	).toEqual({ models: both, flagged: ["maker/oil"], withdrawn: [] });
	expect(await rebuild(["ink", "oil"], { specs, prices: new Error("no answer") })).toEqual({
		models: both,
		flagged: [],
		withdrawn: [],
	});
});
