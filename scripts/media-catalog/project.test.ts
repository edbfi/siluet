import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ledger from "../../docs/media-catalog.v1.json";
import poyoFeed from "../../pricing/v1/poyo.json";
import { retiredPoyoVideoPages } from "../../src/lib/server/providers/poyo/retired-video";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import {
	indexedSpecs,
	modelInputs,
	openApiScope,
	projectCatalog,
	projectOpenApi,
	repin,
	resolveRefs,
	sha256,
	specModels,
} from "./project";
import record from "./sources/sources.json";

const hookLimit = 500 * 1024;
const read = (file: string) => readFileSync(new URL(`./sources/${file}`, import.meta.url), "utf8");
const catalogFile = read(record.catalog.file);
const openapiFile = read(record.openapi.file);

test("both projections are canonical compact JSON under the 500 KB hook with their recorded digests", () => {
	for (const [file, digest] of [
		[catalogFile, record.catalog.projectionSha256],
		[openapiFile, record.openapi.projectionSha256],
	]) {
		expect(`${canonicalJson(JSON.parse(file))}\n`).toBe(file);
		expect(Buffer.byteLength(file)).toBeLessThan(hookLimit);
		expect(sha256(file)).toBe(digest);
	}
	expect(record.catalog.upstreamSha256).toBe(ledger.providers.poyo.discovery.snapshot.sha256);
	expect(record.catalog.revision).toBe(ledger.providers.poyo.discovery.snapshot.revision);
	expect(read(record.catalog.license)).toContain("MIT License");
});

test("the catalog is pinned to Poyo.ai’s 0460d4a; Describe is excluded for text output", () => {
	expect(record.catalog.revision).toBe("0460d4a05d59ca95e0b82b8c4d84cbfe0c76c41e");
	expect(record.catalog.publishedAt).toBe("2026-12-18T08:59:40Z");
	expect(record.catalog.upstreamSha256).toBe(
		"c7802b7344fb80d3abf1051a8ed880d0ac4dbc25667fa559991e53f367005d80",
	);
	expect(record.catalog.upstream).toContain(record.catalog.revision);
	expect(record.catalog.file).toBe("poyo-0460d4a.json");
	// Describe returns text and is counted in the manifest, not in the media projection.
	expect(ledger.providers.poyo.outOfScope.map((row) => row.id)).toEqual(["midjourney-describe"]);
	expect(JSON.parse(openapiFile).manifest).toContainEqual(
		expect.objectContaining({ path: "/api-manual/image-series/midjourney-describe.json" }),
	);
	expect(JSON.parse(openapiFile).models).not.toHaveProperty("midjourney-describe");
	expect(record.openapi.extraIds.ids).toEqual([]);
});

test("the bundled Poyo.ai price feed is no older than the catalog pin", () => {
	// A re-bundle may bring a newer revision than the pin: the basis binds each derived rate to its
	// entry digest, and local-feed.test.ts checks that the bundled pair quotes only bound rows.
	expect(Date.parse(poyoFeed.sourceDate)).toBeGreaterThanOrEqual(
		Date.parse(record.catalog.publishedAt),
	);
	if (poyoFeed.revision === record.catalog.revision)
		expect(poyoFeed.sourceDate).toBe(record.catalog.publishedAt);
});

test("the catalog projection holds the 195 in-scope entries with only the projected fields", () => {
	const { entries, revision } = JSON.parse(catalogFile);
	expect(revision).toBe(record.catalog.revision);
	expect(entries).toHaveLength(195);
	for (const entry of entries)
		expect(Object.keys(entry).sort()).toEqual([
			"billing",
			"category",
			"execution_mode",
			"input_schema",
			"model_id",
			"service_type",
			"status",
		]);
	const listed = ledger.providers.poyo.rows.filter((row) => row.catalogCategory);
	expect(entries.map((entry: { model_id: string }) => entry.model_id).sort()).toEqual(
		listed.flatMap((row) => row.ids).sort(),
	);
});

test("the OpenAPI projection holds the full manifest and only in-scope inputs", () => {
	const projection = JSON.parse(openapiFile);
	expect(projection.manifest).toHaveLength(192);
	expect(projection.index.sha256).toBe(
		"699ac5070652a23bf6b87261881affa1186d8974a7a93f0de99113de4da0b13f",
	);
	// The SHA-256 of the `sha256  path` list in index order, as the inventory records it.
	expect(projection.manifestSha256).toBe(
		"f835d3679edd73110a02dcaf0df9e49f3460eccd7eef62b814e3dc55fee31d8a",
	);
	const scope = openApiScope(catalogFile);
	const models = Object.keys(projection.models);
	expect(models.every((id) => scope.has(id))).toBe(true);
	// 190 of the 195 catalog entries have a spec: the five discovery-only IDs have none. The eight
	// IDs added at ec73207 without one (LTX, Recraft and Sync) gained specs by 31c3c39, and the four
	// Flux 3.1 IDs c7d4ccd adds have their 2026-12-10 spec. The two Veo 3.1 IDs Poyo.ai retired on
	// 2026-12-10 left the spec that day and the catalog at c7d4ccd.
	expect(models).toHaveLength(190);
	expect([...scope].filter((id) => !models.includes(id)).sort()).toEqual([
		"gpt-image-1-edit-official",
		"gpt-image-1-official",
		"gpt-image-1.5-edit-official",
		"gpt-image-1.5-official",
		"veo3.1-extend",
	]);
	// Each in-scope spec's own `info.description`, keyed by its path, so reviewers' one-output
	// quotes are substring-checked offline.
	const specs = new Set(Object.values(projection.models).map((m) => (m as { spec: string }).spec));
	expect(Object.keys(projection.descriptions).every((path) => specs.has(path))).toBe(true);
	expect(projection.descriptions["/api-manual/image-series/qwen-image-2-1.json"]).toStartWith(
		"The Qwen Image 2.1 API generates one image from text",
	);
	expect(projection.descriptions["/api-manual/image-series/seedream-5-0-flash.json"]).toStartWith(
		"The Seedream 5.0 Flash API generates one image from text",
	);
	const used = new Set(Object.values(projection.models).map((m) => (m as { input: string }).input));
	expect(Object.keys(projection.schemas).sort()).toEqual([...used].sort());
	for (const [digest, schema] of Object.entries(projection.schemas))
		expect(sha256(canonicalJson(schema))).toBe(digest);
});

// Fresh fixtures for a re-pin: a two-entry catalog, an index and one spec per shape.
const fixtureCatalog = JSON.stringify({
	has_more: false,
	items: [
		{
			model_id: "fixture-video",
			category: "video",
			status: "stable",
			service_type: "generate",
			execution_mode: "async",
			input_schema: { type: "object", properties: { prompt: { type: "string" } } },
			billing: { type: "fixed" },
			title: "dropped",
		},
		{
			model_id: "fixture-chat",
			category: "chat",
			status: "stable",
			service_type: "generate",
			execution_mode: "sync",
			input_schema: {},
			billing: {},
		},
		{
			model_id: "fixture-image",
			category: "text2img",
			status: "stable",
			service_type: "generate",
			execution_mode: "async",
			input_schema: { type: "object", properties: { prompt: { type: "string" } } },
			billing: { type: "fixed" },
		},
	],
});
const fixtureIndex = `# Fixture\n\n## OpenAPI Specs\n\n- [one](/one.json)\n- [zh](/zh/one.json)\n\n## Other\n\n- [no](/no.json)\n`;
const spec = (models: string[], input: unknown, extra: object = {}) =>
	JSON.stringify({
		components: {
			schemas: {
				SubmitRequest: {
					type: "object",
					properties: { model: { type: "string", enum: models }, input },
				},
				Shared: { type: "object", properties: { prompt: { type: "string" } } },
				...extra,
			},
		},
	});

test("a re-pin fixture projects deterministically and keeps only in-scope entries", () => {
	const projected = projectCatalog(fixtureCatalog, "f00");
	expect(projected).toBe(
		`${canonicalJson({
			entries: ["fixture-image", "fixture-video"].map((model_id) => {
				const item = JSON.parse(fixtureCatalog).items.find(
					(entry: { model_id: string }) => entry.model_id === model_id,
				);
				const { title: _title, ...kept } = item;
				return kept;
			}),
			revision: "f00",
		})}\n`,
	);
	expect(projectCatalog(fixtureCatalog, "f00")).toBe(projected);
	expect(() => projectCatalog(JSON.stringify({ has_more: true, items: [] }), "f00")).toThrow();
	const files: Record<string, string> = {
		"/one.json": JSON.stringify({
			...JSON.parse(spec(["fixture-image", "other"], { $ref: "#/components/schemas/Shared" })),
			info: { description: "The Fixture API generates one image from text." },
		}),
		"/zh/one.json": "{}",
	};
	const openapi = JSON.parse(
		projectOpenApi(fixtureIndex, (path) => files[path], new Set(["fixture-image"]), "2026-01-01"),
	);
	expect(indexedSpecs(fixtureIndex)).toEqual(["/one.json", "/zh/one.json"]);
	// A bullet in the section that is not a recognised spec link fails, naming the line.
	for (const line of [
		"- [one](/one.json) ",
		"- [two](/two.yaml)",
		"- [three](https://x/three.json)",
	])
		expect(() => indexedSpecs(`## OpenAPI Specs\n\n- [one](/one.json)\n${line}\n`)).toThrow(
			`The OpenAPI Specs section lists an unrecognised entry: ${line}`,
		);
	expect(openapi.manifest.map(({ path }: { path: string }) => path)).toEqual([
		"/one.json",
		"/zh/one.json",
	]);
	expect(Object.keys(openapi.models)).toEqual(["fixture-image"]);
	expect(openapi.descriptions).toEqual({
		"/one.json": "The Fixture API generates one image from text.",
	});
	expect(openapi.models["fixture-image"].shared).toBe(true);
	expect(Object.values(openapi.schemas)).toEqual([
		{ type: "object", properties: { prompt: { type: "string" } } },
	]);
});

test("a re-pin verifies the upstream digest before projecting", () => {
	const files: Record<string, string> = {
		"capability-catalog.json": fixtureCatalog,
		"llms.txt": fixtureIndex,
		"openapi/one.json": spec(["fixture-image"], { $ref: "#/components/schemas/Shared" }),
		"openapi/zh/one.json": "{}",
	};
	const expected = {
		...record,
		catalog: { ...record.catalog, revision: "f00", upstreamSha256: sha256(fixtureCatalog) },
	};
	const first = repin((path) => files[path], expected);
	expect(repin((path) => files[path], expected)).toEqual(first);
	expect(first.catalog).toBe(projectCatalog(fixtureCatalog, "f00"));
	expect(JSON.parse(first.openapi).models["fixture-image"].shared).toBeUndefined();
	expect(() =>
		repin(
			(path) => (path === "capability-catalog.json" ? `${fixtureCatalog} ` : files[path]),
			expected,
		),
	).toThrow("recorded SHA-256");
});

test("a remote $ref, a cycle or a missing target fails the projection", () => {
	const document = { components: { schemas: { Loop: { $ref: "#/components/schemas/Loop" } } } };
	expect(() => resolveRefs({ $ref: "https://example.com/schema.json" }, document)).toThrow(
		"Remote",
	);
	expect(() => resolveRefs({ $ref: "other.json#/x" }, document)).toThrow("Remote");
	expect(() => resolveRefs({ $ref: "#/components/schemas/Loop" }, document)).toThrow("Cyclic");
	expect(() => resolveRefs({ $ref: "#/components/schemas/Missing" }, document)).toThrow("Missing");
	const remote = spec(["fixture-image"], { $ref: "https://example.com/input.json" });
	expect(() =>
		projectOpenApi(fixtureIndex, () => remote, new Set(["fixture-image"]), "2026-01-01"),
	).toThrow("Remote");
});

test("a $ref resolves only through own properties", () => {
	const document = { components: { schemas: { Shared: { type: "object" } } } };
	expect(() => resolveRefs({ $ref: "#/__proto__" }, document)).toThrow("Missing");
	expect(() => resolveRefs({ $ref: "#/components/constructor" }, document)).toThrow("Missing");
	expect(resolveRefs({ $ref: "#/components/schemas/Shared" }, document)).toEqual({
		type: "object",
	});
});

test("a malformed catalog entry fails the projection", () => {
	const [item] = JSON.parse(fixtureCatalog).items;
	const page = (changed: object) =>
		JSON.stringify({ has_more: false, items: [{ ...item, ...changed }] });
	expect(() => projectCatalog(JSON.stringify({ has_more: false, items: [null] }), "f00")).toThrow(
		"malformed catalog entry",
	);
	expect(() => projectCatalog(page({ model_id: 7 }), "f00")).toThrow("malformed catalog entry");
	expect(() => projectCatalog(page({ category: null }), "f00")).toThrow("malformed catalog entry");
	for (const [field, value] of [
		["status", 1],
		["service_type", null],
		["execution_mode", ["async"]],
		["input_schema", "object"],
		["billing", []],
	] as const)
		expect(() => projectCatalog(page({ [field]: value }), "f00")).toThrow(
			`fixture-video has a malformed ${field}`,
		);
});

test("a spec without a usable model enum fails unless it is recorded as listing no in-scope model", () => {
	const index = "## OpenAPI Specs\n\n- [one](/one.json)\n";
	const project = (file: string, noModel: string[] = []) =>
		projectOpenApi(index, () => file, new Set(["fixture-image"]), "2026-01-01", new Set(noModel));
	const input = { $ref: "#/components/schemas/Shared" };
	const bare = JSON.stringify({ paths: { "/v1/chat/completions": {} } });
	expect(() => project(bare)).toThrow("/one.json has no usable SubmitRequest.model.enum");
	expect(JSON.parse(project(bare, ["/one.json"])).models).toEqual({});
	const withEnum = (models: unknown) => {
		const document = JSON.parse(spec(["fixture-image"], input));
		document.components.schemas.SubmitRequest.properties.model.enum = models;
		return JSON.stringify(document);
	};
	for (const models of [undefined, [], ["fixture-image", 1], "fixture-image"])
		expect(() => project(withEnum(models))).toThrow("has no usable SubmitRequest.model.enum");
	// A spec recorded as listing no in-scope model fails once it lists one.
	expect(() => project(spec(["fixture-image"], input), ["/one.json"])).toThrow(
		"/one.json is recorded as listing no in-scope model",
	);
	expect(record.openapi.noModelSpecs.paths).toHaveLength(25);
	const manifest = JSON.parse(openapiFile).manifest.map(({ path }: { path: string }) => path);
	for (const path of record.openapi.noModelSpecs.paths) {
		expect(manifest).toContain(path);
		expect(path.startsWith("/zh/")).toBe(false);
	}
});

test("the OpenAPI scope adds only the recorded documented IDs the pinned catalog lacks", () => {
	const { entries } = JSON.parse(catalogFile) as { entries: { model_id: string }[] };
	const pinned = new Set(entries.map((entry) => entry.model_id));
	const documented = ledger.providers.poyo.rows
		.filter((row) => row.contract === "documented")
		.flatMap((row) => row.ids);
	// A retired ID keeps its ledger row for its provider-unsupported keys, and no spec lists it. The
	// catalog may still list one, as 31c3c39 listed Veo 3.1 Fast and Quality, retired on
	// 2026-12-10; c7d4ccd lists none.
	const retired = new Set(retiredPoyoVideoPages.flatMap(({ models }) => models));
	expect([...retired].filter((id) => pinned.has(id)).sort()).toEqual([]);
	const specs = JSON.parse(openapiFile).models;
	expect([...retired].filter((id) => Object.hasOwn(specs, id))).toEqual([]);
	const extra: string[] = record.openapi.extraIds.ids;
	expect(extra).toEqual(documented.filter((id) => !pinned.has(id) && !retired.has(id)).sort());
	expect(record.openapi.extraIds.reason).toBeTruthy();
	expect([...openApiScope(catalogFile)].sort()).toEqual([...pinned, ...extra].sort());
});

test("a discriminator or an allOf branch selects each model's own input", () => {
	const branch = (prompt: number) => ({
		type: "object",
		properties: { input: { type: "object", properties: { prompt: { maxLength: prompt } } } },
	});
	const discriminated = JSON.parse(
		spec(
			["a", "b"],
			{ type: "object" },
			{
				A: branch(1),
				B: branch(2),
				Models: {
					oneOf: [{ $ref: "#/components/schemas/A" }, { $ref: "#/components/schemas/B" }],
					discriminator: {
						propertyName: "model",
						mapping: { a: "#/components/schemas/A", b: "#/components/schemas/B" },
					},
				},
			},
		),
	);
	const inputs = modelInputs(discriminated);
	expect(inputs.get("a")).toEqual({ input: branch(1).properties.input, shared: false });
	expect(inputs.get("b")).toEqual({ input: branch(2).properties.input, shared: false });
	const conditional = JSON.parse(spec(["a", "b"], { $ref: "#/components/schemas/Shared" }));
	conditional.components.schemas.SubmitRequest.allOf = [
		{
			if: { properties: { model: { const: "a" } } },
			// biome-ignore lint/suspicious/noThenProperty: `then` is the JSON Schema keyword under test.
			then: { properties: { input: branch(3).properties.input } },
		},
	];
	const selected = modelInputs(conditional);
	expect(selected.get("a")).toEqual({ input: branch(3).properties.input, shared: false });
	expect(selected.get("b")?.shared).toBe(true);
});

test("an inherited $ref is not a reference", () => {
	const inherited = Object.create({ $ref: "https://example.com/schema.json" }) as never;
	expect(resolveRefs(inherited, {})).toEqual({});
});

test("a spec that repeats a model ID fails the projection", () => {
	const document = JSON.parse(spec(["fixture-image", "fixture-image"], { type: "object" }));
	expect(() => specModels(document)).toThrow("SubmitRequest.model.enum repeats fixture-image");
	expect(() =>
		projectOpenApi(
			"## OpenAPI Specs\n\n- [one](/one.json)\n",
			() => JSON.stringify(document),
			new Set(["fixture-image"]),
			"2026-01-01",
		),
	).toThrow("repeats fixture-image");
});

test("a spec recorded as listing no in-scope model fails once it names one outside an example", () => {
	const index = "## OpenAPI Specs\n\n- [one](/one.json)\n";
	const project = (document: object) =>
		projectOpenApi(
			index,
			() => JSON.stringify(document),
			new Set(["fixture-image"]),
			"2026-01-01",
			new Set(["/one.json"]),
		);
	const request = (model: object, extra: object = {}) => ({
		components: {
			schemas: { Request: { type: "object", properties: { model } }, ...extra },
		},
	});
	// Out-of-scope music and voice `Request` specs stay recorded.
	expect(
		JSON.parse(project(request({ type: "string", enum: ["generate-mashup"] }))).models,
	).toEqual({});
	const listed = "/one.json is recorded as listing no in-scope model";
	expect(() =>
		project(request({ type: "string", enum: ["generate-mashup", "fixture-image"] })),
	).toThrow(listed);
	expect(() =>
		project({
			paths: {
				"/x": {
					post: {
						requestBody: {
							content: {
								"application/json": {
									schema: { properties: { model: { const: "fixture-image" } } },
								},
							},
						},
					},
				},
			},
		}),
	).toThrow(listed);
	expect(() =>
		project(
			request(
				{ $ref: "#/components/schemas/Ids" },
				{ Ids: { type: "string", enum: ["fixture-image"] } },
			),
		),
	).toThrow(listed);
	// Any in-scope ID outside an example trips it: a path parameter, a combinator, a default.
	expect(() =>
		project({
			paths: {
				"/v1/{model}": {
					post: {
						parameters: [{ name: "model", in: "path", schema: { enum: ["fixture-image"] } }],
					},
				},
			},
		}),
	).toThrow(listed);
	expect(() => project(request({ anyOf: [{ const: "fixture-image" }] }))).toThrow(listed);
	expect(() => project(request({ type: "string", default: "fixture-image" }))).toThrow(listed);
	// An ID as a key, as in a discriminator mapping, or as a property named `example`, trips it.
	expect(() =>
		project(
			request({
				type: "string",
				discriminator: { propertyName: "model", mapping: { "fixture-image": "#/x" } },
			}),
		),
	).toThrow(listed);
	expect(() =>
		project({
			components: {
				schemas: { Request: { properties: { example: { enum: ["fixture-image"] } } } },
			},
		}),
	).toThrow(listed);
	// An example naming an in-scope ID, and a SubmitRequest listing only out-of-scope IDs, stay.
	expect(
		JSON.parse(
			project(request({ type: "string", example: "fixture-image", examples: ["fixture-image"] })),
		).models,
	).toEqual({});
	expect(
		JSON.parse(
			project({
				components: {
					schemas: {
						SubmitRequest: {
							type: "object",
							properties: { model: { type: "string", enum: ["generate-mashup"] } },
						},
					},
				},
			}),
		).models,
	).toEqual({});
	expect(record.openapi.noModelSpecs.reason).toBe(
		"Listed English specs that list no in-scope model (non-model endpoints; out-of-scope music and voice `Request` specs); digested in the manifest only.",
	);
});
