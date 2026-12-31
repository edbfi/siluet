import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonObject } from "../src/lib/core/json";
import { drivers } from "../src/lib/providers";
import { buildAll, buildProvider, summarize } from "./build";
import { docPages } from "./formats/doc-pages";
import { jsonCatalog } from "./formats/json-catalog";
import { FinalError } from "./get";
import { billing } from "./prices/billing";
import { priceGuides } from "./prices/price-guides";
import { loadProviders } from "./providers";
import { receive } from "./publish/receive";
import type { Corrections, PriceReader, Source } from "./source";
import { writeCatalog } from "./write";

const url = "https://api.example.com/models";
const catalogAt = (url: string) =>
	jsonCatalog({ url, operation: "generate", categories: { image: "image", video: "video" } });
const source: Source = {
	provider: "demo",
	hosts: ["api.example.com"],
	models: catalogAt(url),
	prices: billing(),
	operations: { generate: { route: "POST /submit" } },
};
const corrections: Corrections = {
	exclude: { describe: "It returns text." },
	output: { dub: "video" },
	titles: { b: { tag: "Search tag", seed: "Not used" } },
};
const now = "2030-01-02T03:04:05.000Z";

const row = (model_id: string, changes: JsonObject = {}): JsonObject => ({
	model_id,
	category: "image",
	title: model_id.toUpperCase(),
	input_schema: {
		type: "object",
		required: ["prompt"],
		additionalProperties: false,
		properties: {
			prompt: { type: "string", example: "A cat" },
			seed: { type: "integer" },
			size: { type: "string", default: "wide", enum: ["1:1"] },
			tag: { type: "string", pattern: "(a+)+$" },
		},
	},
	examples: [{ prompt: "A cat" }, { prompt: 1, mood: "calm" }],
	billing: { credits: 2, unit: "request" },
	...changes,
});

const build = (rows: (JsonObject | null)[], previous?: string) =>
	buildProvider({ source, corrections }, previous ? [previous] : [], now, async (url) => {
		const at = Number(new URL(url).searchParams.get("cursor") ?? 0);
		const next_cursor = at + 2 < rows.length ? String(at + 2) : null;
		return JSON.stringify({ data: { items: rows.slice(at, at + 2), next_cursor } });
	});
const names = (prefix: string, count: number) =>
	Array.from({ length: count }, (_, at) => row(`${prefix}-${at}`));

let folder: string;
beforeAll(async () => {
	folder = await mkdtemp(join(tmpdir(), "catalog-"));
});
afterAll(() => rm(folder, { recursive: true }));

test("names an option that has only a code, and keeps the provider's own title", async () => {
	const properties = { prompt: { type: "string" }, seed: { type: "integer", title: "Start" } };
	const input_schema = { type: "object", properties: { ...properties, tag: { type: "string" } } };
	const { models } = await build([row("b", { input_schema }), row("a", { input_schema })]);
	const titles = models.map(({ input }) =>
		Object.values(input.properties ?? {}).map(({ title }) => title),
	);
	expect(titles).toEqual([
		[undefined, "Start", undefined],
		[undefined, "Start", "Search tag"],
	]);
});

test("a model that cannot be read keeps what its title said about its name", async () => {
	const days = join(folder, "names");
	const shared = { title: "Sketch 1.1 Image Generation" };
	const hot = row("sketch-2-hot", { title: "Sketch 2 Mild" });
	const old = row("sketch-1.0", shared);
	const first = await build([hot, old, row("sketch-1.1", shared)]);
	const names = ["Sketch 1.0", "Sketch 1.1", "sketch-2-hot"];
	expect(first.models.map(({ title }) => title)).toEqual(names);
	await writeCatalog(days, [first], now);

	const unread = { input_schema: null };
	const next = await build([{ ...hot, ...unread }, old, row("sketch-1.1", unread)], days);
	expect(next.changes.kept.map(({ id }) => id)).toEqual(["sketch-1.1", "sketch-2-hot"]);
	expect(next.models.map(({ title }) => title)).toEqual(names);
	const why = ({ notes }: typeof first) =>
		notes.filter(({ text }) => text.includes("reviewed name")).map(({ subject }) => subject);
	expect([why(first), why(next)]).toEqual([["sketch-2-hot"], ["sketch-2-hot"]]);
});

test("publishes good models and reports the rest", async () => {
	const result = await build([
		row("b"),
		row("a", { category: "video" }),
		row("song", { category: "audio" }),
		row("describe"),
		row("dub"),
		row("broken", { input_schema: { $ref: "#/elsewhere" } }),
		row("hostile", { input_schema: JSON.parse('{"type":"object","properties":{"__proto__":{}}}') }),
	]);
	expect(result.models.map(({ id, output }) => [id, output])).toEqual([
		["a", "video"],
		["b", "image"],
		["dub", "video"],
	]);
	const [model] = result.models;
	expect(model).toMatchObject({
		operation: "generate",
		title: "A",
		examples: [{ prompt: "A cat" }],
		price: { currency: "credits", rule: { kind: "number", value: 2 }, readAt: now },
		source: { url: url, readAt: now },
	});
	expect(model?.input.properties).toMatchObject({ prompt: { examples: ["A cat"] } });
	expect(model?.input.properties?.size?.default).toBeUndefined();
	expect(model?.input.properties?.tag?.pattern).toBeUndefined();

	const notes = result.notes.map(({ subject, text }) => `${subject}: ${text}`);
	expect(notes).toContain(`${url}: Left out these categories: audio.`);
	expect(notes).toContain("broken: The request refers to another schema");
	expect(notes).toContain("hostile: The request has an unusable option name");
	expect(notes).toContain("generate a: Example 2: prompt must be text.");
	expect(notes).toContain("generate a: Example 2: mood is not an option of this model.");
	expect(notes).toContain(
		'a: size: Its documented default "wide" does not fit, so it is left out.',
	);
	expect(notes).toContain("a: tag: Its text pattern could run too long, so it is left out.");
	expect(result.evidence.filter(({ model }) => model.id === "a").map(({ path }) => path)).toEqual([
		[],
		["prompt"],
		["seed"],
		["size"],
		["tag"],
	]);
	expect(summarize(result)).toMatchObject({
		models: 3,
		examples: "3 of 6 fit",
		prices: { exact: 3 },
		added: 3,
	});
});

test("writes a catalog whose index matches its files", async () => {
	await writeCatalog(folder, [{ ...(await build([row("a"), row("b")])), license: "Terms" }], now);
	const index = JSON.parse(await readFile(join(folder, "index.json"), "utf8"));
	expect(index).toMatchObject({ format: 1, builtAt: now });
	expect(Object.keys(index.files)).toEqual([
		"demo/models.json",
		"demo/evidence.json",
		"demo/LICENSE",
		"changes/2030-01-02.json",
	]);
	for (const [path, { sha256, bytes }] of Object.entries<{ sha256: string; bytes: number }>(
		index.files,
	)) {
		const content = await readFile(join(folder, path));
		expect(new Bun.CryptoHasher("sha256").update(content).digest("hex")).toBe(sha256);
		expect(content.byteLength).toBe(bytes);
	}
});

test("keeps the last good version of a model that cannot be read", async () => {
	const { input_schema } = row("a");
	const properties = {
		...((input_schema as JsonObject).properties as JsonObject),
		extra: { type: "string" },
	};
	const changed = row("a", { input_schema: { ...(input_schema as JsonObject), properties } });
	const next = await build([changed, row("b", { input_schema: null })], folder);
	expect(next.models.map(({ id }) => id)).toEqual(["a", "b"]);
	expect(next.changes).toEqual({
		added: [],
		changed: [
			{ model: { provider: "demo", operation: "generate", id: "a" }, what: ["Added extra"] },
		],
		withdrawn: [],
		kept: [{ provider: "demo", operation: "generate", id: "b" }],
	});
	expect(next.evidence.filter(({ model }) => model.id === "b")).toHaveLength(5);
});

test("keeps the last good version of a model that the app could not read", async () => {
	const { input_schema } = row("a");
	const properties = {
		...((input_schema as JsonObject).properties as JsonObject),
		seed: { type: "integer", maximum: 7 },
	};
	const changed = row("a", { input_schema: { ...(input_schema as JsonObject), properties } });
	const items = [changed, row("b", { description: "New" })];
	// A number this large is read as infinite and written as null.
	const reply = JSON.stringify({ data: { items } }).replace('"maximum":7', '"maximum":1e999');
	const next = await buildProvider({ source, corrections }, [folder], now, async () => reply);
	expect(next.models.map(({ description }) => description)).toEqual([undefined, "New"]);
	expect(next.changes.kept.map(({ id }) => id)).toEqual(["a"]);
	expect(next.notes).toContainEqual({
		about: "model",
		subject: "generate a",
		text: "Its description has an unexpected shape.",
		urgent: true,
	});
});

test("merges equal entries, and keeps the last version of a model described in two ways", async () => {
	const other = row("a", { title: "Other" });
	const next = await build([row("a"), row("b"), row("b"), other], folder);
	expect(next.models.map(({ id, title }) => [id, title])).toEqual([
		["a", "A"],
		["b", "B"],
	]);
	expect(next.changes.kept.map(({ id }) => id)).toEqual(["a"]);
	expect(next.notes.filter(({ urgent }) => urgent)).toEqual([
		{
			about: "model",
			subject: "a",
			text: "The catalog describes it twice, in different ways.",
			urgent: true,
		},
	]);
});

test("keeps a model that lost most of its options", async () => {
	const small = { type: "object", properties: { seed: { type: "integer" } } };
	const next = await build([row("a", { input_schema: small }), row("b")], folder);
	expect(Object.keys(next.models[0]?.input.properties ?? {})).toHaveLength(4);
	expect(next.changes.kept).toHaveLength(1);
});

test("withdraws a model that no listing has, but stops when many vanish", async () => {
	const next = await build([row("a")], folder);
	expect(next.changes.withdrawn.map(({ id }) => id)).toEqual(["b"]);
	expect(next.models.map(({ id }) => id)).toEqual(["a"]);

	const large = join(folder, "large");
	await writeCatalog(large, [await build(names("m", 20))], now);
	expect((await build(names("m", 15), large)).changes.withdrawn).toHaveLength(5);
	const many = await build(names("m", 14), large);
	expect(many.models).toHaveLength(20);
	// Their prices can still be read.
	const billing = { credits: 3, unit: "request" };
	const raised = await build(
		names("m", 14).map((it) => ({ ...it, billing })),
		large,
	);
	const totals = raised.models.map(({ price }) => price?.text.includes("3 per request"));
	expect(totals.filter(Boolean)).toHaveLength(14);
	const description = "HD costs 5 extra credits.";
	const unclear = await build(
		names("m", 14).map((it) => ({ ...it, description })),
		large,
	);
	expect(unclear.models.filter(({ price }) => price?.rule)).toHaveLength(6);
	// Nothing is said about models that are not in the catalog.
	const renamed = await build(names("x", 20), large);
	const ids = new Set(renamed.evidence.map(({ model }) => model.id));
	expect([...ids].filter((id) => !id.startsWith("m-"))).toEqual([]);
	expect(many.notes.map(({ text }) => text)).toContainEqual(
		expect.stringContaining("6 of 20 models disappeared at once"),
	);
});

test("reports an entry that cannot be read, and withdraws nothing if its ID is missing", async () => {
	const urgent = ({ notes }: Awaited<ReturnType<typeof build>>) =>
		notes.filter(({ urgent }) => urgent).map(({ subject, text }) => `${subject}: ${text}`);
	const named = await build(
		[row("a", { description: "Changed" }), row("b", { category: null })],
		folder,
	);
	expect(named.models.map(({ description }) => description)).toEqual(["Changed", undefined]);
	expect(named.changes.kept.map(({ id }) => id)).toEqual(["b"]);
	expect(urgent(named)).toEqual(["b: Its entry has no readable category."]);

	for (const entry of [row("b", { model_id: 7 }), null]) {
		const nameless = await build([row("a", { description: "Changed" }), entry], folder);
		expect(nameless.models.map(({ description }) => description)).toEqual(["Changed", undefined]);
		expect(nameless.changes.withdrawn).toEqual([]);
		expect(urgent(nameless)).toEqual([`${url}: Entry 2 has no readable model ID.`]);
	}
});

test("a provider that fails keeps its last catalog, and the others are published", async () => {
	const entry = (provider: string) => ({
		source: { ...source, provider, models: catalogAt(`https://api.example.com/${provider}`) },
		corrections,
	});
	const entries = [entry("left"), entry("right")];
	const [day1, day2] = ["2025-01-01T00:00:00.000Z", "2025-01-02T00:00:00.000Z"];
	const buildBoth = (description: string, previous?: string, failing: string[] = []) =>
		buildAll(
			entries,
			previous ? [previous] : [],
			description === "First" ? day1 : day2,
			async (url) => {
				if (failing.some((name) => url.endsWith(name))) throw new Error("HTTP 404");
				return JSON.stringify({ data: { items: [row("a", { description })] } });
			},
		);
	const first = join(folder, "both");
	const last = await buildBoth("First");
	await writeCatalog(first, last, day1);

	const next = await buildBoth("Second", first, ["left"]);
	expect(next[0]).toMatchObject({ models: last[0]?.models, evidence: last[0]?.evidence });
	expect(next[0]?.changes.kept.map(({ id }) => id)).toEqual(["a"]);
	expect(next[0]?.notes).toEqual([
		{
			about: "provider",
			subject: "left",
			text: "Its models stay as they were: HTTP 404",
			urgent: true,
		},
	]);
	expect(next[1]?.models.map(({ description }) => description)).toEqual(["Second"]);
	const second = join(folder, "both-next");
	await writeCatalog(second, next, day2);
	const { models } = await receive(second, [{ provider: "left" }, { provider: "right" }]);
	expect(models.map(({ description }) => description)).toEqual(["First", "Second"]);

	const neither = await buildBoth("Second", first, ["left", "right"]);
	expect(neither.map(({ models }) => models)).toEqual(last.map(({ models }) => models));
	expect(buildBoth("First", undefined, ["left"])).rejects.toThrow(
		"left failed and cannot keep a last catalog: HTTP 404",
	);
});

/** A price page of its own with one price for each model ID. */
const pricePage =
	(prices: Record<string, number> | Error): PriceReader =>
	async ({ readAt }) => {
		if (prices instanceof Error) throw prices;
		return {
			notes: [],
			listing: new Set(Object.keys(prices)),
			priceOf({ id }) {
				const value = prices[id];
				if (value === undefined) return { state: "read" };
				const rule = { kind: "number", value } as const;
				return {
					state: "read",
					price: { currency: "USD", basis: "list", text: `$${value}`, rule, readAt },
				};
			},
		};
	};

test("models and prices from different pages fail apart", async () => {
	const buildApart = (
		rows: JsonObject[] | Error,
		prices: Record<string, number> | Error,
		previous: string[],
	) =>
		buildAll(
			[{ source: { ...source, prices: pricePage(prices) }, corrections }],
			previous,
			now,
			async () => {
				if (rows instanceof Error) throw rows;
				return JSON.stringify({ data: { items: rows } });
			},
		);
	const shown = ([built]: Awaited<ReturnType<typeof buildApart>>) =>
		built?.models.map(({ id, description = "", price, possiblyWithdrawn }) =>
			[id, description, price?.text, possiblyWithdrawn && "?"].filter(Boolean).join(" "),
		);
	const urgent = ([built]: Awaited<ReturnType<typeof buildApart>>) =>
		built?.notes.filter(({ urgent }) => urgent).map(({ text }) => text);
	const last = join(folder, "apart");
	await writeCatalog(last, await buildApart([row("a"), row("b")], { a: 1, b: 1 }, []), now);

	const noModels = await buildApart(new Error("New layout"), { a: 2, b: 3 }, [last]);
	expect(shown(noModels)).toEqual(["a $2", "b $3"]);
	expect(urgent(noModels)).toEqual(["Its models stay as they were: New layout"]);
	expect(noModels[0]?.notes).toHaveLength(1);
	expect(noModels[0]?.changes.changed.map(({ what }) => what)).toEqual([
		["Changed the price"],
		["Changed the price"],
	]);

	// Without the price page, nobody knows whether it still lists the missing model.
	const noPrices = await buildApart([row("a", { description: "New" })], new Error("New layout"), [
		last,
	]);
	expect(shown(noPrices)).toEqual(["a New $1", "b $1"]);
	expect(urgent(noPrices)).toEqual(["Its prices stay as they were: New layout"]);

	expect(shown(await buildApart([row("a")], { a: 1, b: 1 }, [last]))).toEqual(["a $1", "b $1 ?"]);
	const gone = await buildApart([row("a")], { a: 1, new: 5 }, [last]);
	expect(shown(gone)).toEqual(["a $1"]);
	expect(gone[0]?.notes.map(({ text }) => text)).toContain(
		"It has a price but no readable page describes it.",
	);
});

test("a price reader hears of an operation that seems gone, since it may stay", async () => {
	const last = join(folder, "operations");
	const built = await build([row("a")]);
	const extend = built.models.map((model) => ({ ...model, operation: "extend" }));
	await writeCatalog(last, [{ ...built, models: [...built.models, ...extend] }], now);
	let asked: string[] = [];
	const prices: PriceReader = async (_, keys) => {
		asked = keys.map(({ operation }) => operation);
		return { notes: [], priceOf: () => ({ state: "read" }) };
	};
	const reply = JSON.stringify({ data: { items: [row("a")] } });
	const entry = { source: { ...source, prices }, corrections };
	await buildProvider(entry, [last], now, async () => reply);
	expect(asked).toEqual(["generate", "extend"]);
});

test("a price reader hears from a page whose options cannot be used", async () => {
	const wasFree: PriceReader = async ({ readAt }) => ({
		notes: [],
		priceOf: (_, draft) =>
			draft?.priceData?.isFree === false
				? { state: "unread", isNotFree: true }
				: {
						state: "read",
						price: {
							...{ currency: "USD", basis: "exact", text: "Free", readAt },
							rule: { kind: "number", value: 0 },
						},
					},
	});
	const models: Source["models"] = async (context) => {
		const reading = await source.models(context);
		for (const draft of reading.drafts) draft.priceData = { isFree: !!draft.spec };
		return reading;
	};
	const next = (input: JsonObject, previous: string[]) =>
		buildProvider(
			{ source: { ...source, models, prices: wasFree }, corrections },
			previous,
			now,
			async () => JSON.stringify({ data: { items: [row("a", input)] } }),
		);
	const last = join(folder, "free");
	await writeCatalog(last, [await next({}, [])], now);
	const { models: kept, changes } = await next({ input_schema: null }, [last]);
	expect(changes.kept).toHaveLength(1);
	expect(kept[0]?.price).toBeUndefined();
});

test("a provider that is not published yet starts from the bundled copy", async () => {
	const other = join(folder, "other");
	await writeCatalog(other, [{ ...(await build([row("a")])), provider: "else" }], now);
	const next = await buildProvider({ source, corrections }, [other, folder], now, async () => {
		throw new Error("HTTP 503");
	});
	expect(next.models.map(({ id }) => id)).toEqual(["a", "b"]);
});

test("refuses a last catalog that was altered", async () => {
	const altered = join(folder, "altered");
	await writeCatalog(altered, [await build([row("a")])], now);
	await writeFile(join(altered, "demo/models.json"), "{}");
	expect(build([row("a")], altered)).rejects.toThrow("does not match its index");
});

test("a reference page that no longer describes a request keeps its models, not a withdrawn price", async () => {
	const site = "https://docs.example.com";
	const docs: Source = {
		provider: "demo",
		hosts: ["docs.example.com"],
		models: docPages({
			index: `${site}/llms.txt`,
			pages: ["/reference/"],
			models: { url: `${site}/models.md`, headings: { image: "Image", video: "Video" } },
			referenceField: "order_id",
		}),
		prices: priceGuides({ list: `${site}/prices`, guides: `${site}/guide/`, field: "tables" }),
		operations: { draw: { route: "POST /draw" }, film: { route: "POST /film" } },
	};
	const page = (route: string) => {
		const request = { route, body: { model: "one", prompt: "A cat" } };
		const code = `curl https://api.example.com${route} -d '${JSON.stringify(request.body)}'`;
		const api = `POST https://api.example.com${route}`;
		const data = { api, title: route, fields: [], examples: { request: [{ code }] } };
		return `<script type="application/json" id="docs-playground-data">${JSON.stringify(data)}</script>
			<article class="docs-api-main">A request</article>`;
	};
	const buildDocs = (film: string, previous?: string, changes: Corrections = {}) => {
		const files: Record<string, string> = {
			[`${site}/llms.txt`]: `[Draw](${site}/reference/draw) [Film](${site}/reference/film)`,
			[`${site}/models.md`]: "## Image\n| `one` |\n## Video\n| `two` |\n",
			[`${site}/prices`]: '{"data":[{"model_name":"other"}]}',
			[`${site}/reference/draw`]: page("/draw"),
			[`${site}/reference/film`]: film,
			[`${site}/guide/one`]: `<script>self.__next_f.push([1,${JSON.stringify('"tables":{"one":null}')}])</script>`,
		};
		const get = async (url: string) =>
			files[url] ?? Promise.reject(new FinalError("HTTP 404", 404));
		return buildProvider(
			{ source: docs, corrections: changes },
			previous ? [previous] : [],
			now,
			get,
		);
	};
	const first = join(folder, "docs");
	await writeCatalog(first, [await buildDocs(page("/film"))], now);
	const operations = ({ models }: { models: { operation: string }[] }) =>
		models.map(({ operation }) => operation);

	const away = await buildDocs("<html>Back soon</html>", first);
	expect(operations(away)).toEqual(["draw", "film"]);
	expect(away.changes).toMatchObject({ withdrawn: [], kept: [{ operation: "film" }] });
	expect(away.notes.filter(({ urgent }) => urgent)).toEqual([
		{
			about: "page",
			subject: `${site}/reference/film`,
			text: "It described models before and now describes none.",
			urgent: true,
		},
	]);
	// The bundled copy has no evidence.
	const bare = join(folder, "docs-bare");
	await writeCatalog(bare, [{ ...(await buildDocs(page("/film"))), evidence: [] }], now);
	expect(operations(await buildDocs("<html>Back soon</html>", bare))).toEqual(["draw", "film"]);
	// A route that was left out on purpose is not a page that broke.
	const excluded = await buildDocs(page("/film"), first, { exclude: { "POST /film": "Not used" } });
	expect(operations(excluded)).toEqual(["draw"]);
	expect(excluded.notes.filter(({ urgent }) => urgent)).toEqual([]);

	const priced = join(folder, "docs-priced");
	const last = await buildDocs(page("/film"));
	const price = { currency: "USD", basis: "list", text: "$1", readAt: now } as const;
	await writeCatalog(
		priced,
		[{ ...last, models: last.models.map((model) => ({ ...model, price })) }],
		now,
	);
	const next = await buildDocs(page("/film"), priced);
	expect(next.models.map(({ price }) => price)).toEqual([undefined, undefined]);
	expect(next.notes.filter(({ urgent }) => urgent)).toEqual([]);
});

test("every provider in the app's list has a source for the catalog", async () => {
	const loaded = await loadProviders();
	expect(loaded.map(({ source }) => [source.provider, source.operations])).toEqual(
		drivers.map(({ id, operations }) => [id, operations]),
	);
});
