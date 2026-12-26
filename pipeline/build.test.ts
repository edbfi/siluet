import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonObject } from "../src/lib/core/json";
import { drivers } from "../src/lib/providers";
import { buildAll, buildProvider, loadProviders, summarize } from "./build";
import { FinalError } from "./get";
import { receive } from "./publish/receive";
import type { Corrections, Source } from "./source";
import { writeCatalog } from "./write";

const source: Source = {
	provider: "demo",
	hosts: ["api.example.com"],
	format: "json-catalog",
	url: "https://api.example.com/models",
	operation: "generate",
	operations: { generate: { route: "POST /submit" } },
	categories: { image: "image", video: "video" },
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
	buildProvider({ source, corrections }, previous, now, async (url) => {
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
		source: { url: source.url, readAt: now },
	});
	expect(model?.input.properties).toMatchObject({ prompt: { examples: ["A cat"] } });
	expect(model?.input.properties?.size?.default).toBeUndefined();
	expect(model?.input.properties?.tag?.pattern).toBeUndefined();

	const notes = result.notes.map(({ subject, text }) => `${subject}: ${text}`);
	expect(notes).toContain(`${source.url}: Left out these categories: audio.`);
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
	const items = [changed, row("b", { title: "New" })];
	// A number this large is read as infinite and written as null.
	const reply = JSON.stringify({ data: { items } }).replace('"maximum":7', '"maximum":1e999');
	const next = await buildProvider({ source, corrections }, folder, now, async () => reply);
	expect(next.models.map(({ title }) => title)).toEqual(["A", "New"]);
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
	expect(build(names("m", 14), large)).rejects.toThrow("6 of 20 models disappeared at once");
});

test("reports an entry that cannot be read, and withdraws nothing if its ID is missing", async () => {
	const urgent = ({ notes }: Awaited<ReturnType<typeof build>>) =>
		notes.filter(({ urgent }) => urgent).map(({ subject, text }) => `${subject}: ${text}`);
	const named = await build([row("a", { title: "Changed" }), row("b", { category: null })], folder);
	expect(named.models.map(({ title }) => title)).toEqual(["Changed", "B"]);
	expect(named.changes.kept.map(({ id }) => id)).toEqual(["b"]);
	expect(urgent(named)).toEqual(["b: Its entry has no readable category."]);

	for (const entry of [row("b", { model_id: 7 }), null]) {
		const nameless = await build([row("a", { title: "Changed" }), entry], folder);
		expect(nameless.models.map(({ title }) => title)).toEqual(["Changed", "B"]);
		expect(nameless.changes.withdrawn).toEqual([]);
		expect(urgent(nameless)).toEqual([`${source.url}: Entry 2 has no readable model ID.`]);
	}
});

test("a provider that fails keeps its last catalog, and the others are published", async () => {
	const entry = (provider: string) => ({
		source: { ...source, provider, url: `https://api.example.com/${provider}` },
		corrections,
	});
	const entries = [entry("left"), entry("right")];
	const [day1, day2] = ["2025-01-01T00:00:00.000Z", "2025-01-02T00:00:00.000Z"];
	const buildBoth = (title: string, previous?: string, failing: string[] = []) =>
		buildAll(entries, previous, title === "First" ? day1 : day2, async (url) => {
			if (failing.some((name) => url.endsWith(name))) throw new Error("HTTP 404");
			return JSON.stringify({ data: { items: [row("a", { title })] } });
		});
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
			text: "Its build failed, so its last catalog stays: HTTP 404",
			urgent: true,
		},
	]);
	expect(next[1]?.models.map(({ title }) => title)).toEqual(["Second"]);
	const second = join(folder, "both-next");
	await writeCatalog(second, next, day2);
	const { models } = await receive(second, [{ provider: "left" }, { provider: "right" }]);
	expect(models.map(({ title }) => title)).toEqual(["First", "Second"]);

	expect(buildBoth("Second", first, ["left", "right"])).rejects.toThrow("Every provider failed");
	expect(buildBoth("First", undefined, ["left"])).rejects.toThrow("left has no earlier catalog");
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
		format: "doc-pages",
		index: `${site}/llms.txt`,
		pages: ["/reference/"],
		models: { url: `${site}/models.md`, headings: { image: "Image", video: "Video" } },
		operations: { draw: { route: "POST /draw" }, film: { route: "POST /film" } },
		referenceField: "order_id",
		prices: { list: `${site}/prices`, guides: `${site}/guide/`, field: "tables" },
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
			[docs.index]: `[Draw](${site}/reference/draw) [Film](${site}/reference/film)`,
			[`${site}/models.md`]: "## Image\n| `one` |\n## Video\n| `two` |\n",
			[`${site}/prices`]: '{"data":[{"model_name":"other"}]}',
			[`${site}/reference/draw`]: page("/draw"),
			[`${site}/reference/film`]: film,
			[`${site}/guide/one`]: `<script>self.__next_f.push([1,${JSON.stringify('"tables":{"one":null}')}])</script>`,
		};
		const get = async (url: string) =>
			files[url] ?? Promise.reject(new FinalError("HTTP 404", 404));
		return buildProvider({ source: docs, corrections: changes }, previous, now, get);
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
