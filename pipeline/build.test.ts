import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonObject } from "../src/lib/core/json";
import { drivers } from "../src/lib/providers";
import { buildProvider, loadProviders, summarize } from "./build";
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

const build = (rows: JsonObject[], previous?: string) =>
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

test("refuses a last catalog that was altered", async () => {
	const altered = join(folder, "altered");
	await writeCatalog(altered, [await build([row("a")])], now);
	await writeFile(join(altered, "demo/models.json"), "{}");
	expect(build([row("a")], altered)).rejects.toThrow("does not match its index");
});

test("every provider in the app's list has a source for the catalog", async () => {
	const loaded = await loadProviders();
	expect(loaded.map(({ source }) => [source.provider, source.operations])).toEqual(
		drivers.map(({ id, operations }) => [id, operations]),
	);
});
