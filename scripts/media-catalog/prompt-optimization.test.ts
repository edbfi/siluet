import { expect, test } from "bun:test";
import { validDerivedBody } from "../../src/lib/server/services/queue/derived";
import { derivedWording } from "../../src/lib/shared/image-studio/catalog-review";
import {
	createDerivedDraft,
	validateDerivedDraft,
} from "../../src/lib/shared/image-studio/derived";
import { createImageReview } from "../../src/lib/shared/image-studio/review";
import { buildToapisDerivedTemplate } from "../../src/lib/shared/image-studio/toapis-derived";
import { optionClass } from "../../src/lib/shared/media-catalog/eligibility";
import { queueRowFor } from "../../src/lib/shared/media-catalog/image-queue";
import { validateBody } from "../../src/lib/shared/media-catalog/schema";
import { toapisAdmittedPages } from "../../src/lib/shared/media-catalog/toapis/descriptors";
import { toapisRules } from "../../src/lib/shared/media-catalog/toapis/rules";
import { seedream50Page } from "../../src/lib/shared/media-catalog/toapis/seedream-5.0";
import { toapisQueueRows, toapisSchemas } from "./toapis-derive";

const wire = "metadata.optimize_prompt_options";
const search = "metadata.tools";
const rows = toapisQueueRows().filter((row) => row.fields.some((field) => field.wire === wire));

test("only seven Seedream operations offer prompt optimization", () => {
	const ordinary = ["text-to-image", "reference-image-edit"];
	expect(rows.map(({ key }) => [key.model, key.operation]).sort()).toEqual(
		[
			...[...ordinary, "sequential-image-set"].map((op) => ["doubao-seedream-5-0", op]),
			...["doubao-seedream-5-0-pro", "doubao-seedream-5-0-pro-global"].flatMap((model) =>
				ordinary.map((op) => [model, op]),
			),
		].sort(),
	);
});

for (const row of rows)
	test(`${row.key.model} ${row.key.operation} binds only a closed Standard object`, () => {
		const { key } = row;
		const page = toapisAdmittedPages.find((page) => page.models.includes(key.model));
		if (!page) throw new Error("Missing Seedream descriptor.");
		const schemas = toapisSchemas(row, page);
		const draft = createDerivedDraft(row, "A lantern in a meadow");
		const ref = {
			kind: "url" as const,
			url: "https://media.example.com/private.png",
			hostname: "media.example.com",
		};
		if (row.references) draft.references = [{ kind: "url", url: ref.url }];
		const check = (options: Record<string, unknown>) =>
			validateDerivedDraft(row, { ...draft, options: { ...draft.options, ...options } });
		expect(draft.options).not.toHaveProperty([wire]);
		const build = (options: Record<string, unknown>) => {
			const verified = check(options);
			if (!verified.ok) throw new Error(JSON.stringify(verified.errors));
			const request = buildToapisDerivedTemplate(row, verified.draft);
			expect(validDerivedBody(key, schemas, request)).toBe(true);
			return request;
		};
		const omitted = build({});
		expect(omitted.body.metadata).not.toHaveProperty("optimize_prompt_options");
		const supplied = build({ [wire]: "standard" });
		const setting = { mode: "standard" };
		if (key.model === "doubao-seedream-5-0") {
			const series = key.operation === "sequential-image-set";
			expect(omitted.body.metadata).not.toHaveProperty("tools");
			const tools = [{ type: "web_search" }];
			for (const standard of [false, true]) {
				const request = build({ [search]: "web_search", ...(standard && { [wire]: "standard" }) });
				expect<unknown>(request.body).toEqual({
					model: "doubao-seedream-5-0",
					prompt: "A lantern in a meadow",
					size: "1:1",
					n: series ? 2 : 1,
					...(row.references && { image_urls: [ref.url] }),
					disable_nsfw: false,
					metadata: {
						resolution: "3K",
						output_format: "png",
						tools,
						...(series && {
							sequential_image_generation: "auto",
							sequential_image_generation_options: { max_images: 2 },
						}),
						...(standard && { optimize_prompt_options: setting }),
						watermark: false,
					},
				});
			}
		} else expect(check({ [search]: "web_search" }).ok).toBeFalse();
		const offer = queueRowFor(key);
		if (!offer) throw new Error("Missing Seedream offer.");
		const wording = derivedWording(offer).samePath;
		expect(wording).toContain(page.markdownSha256.slice(0, 7));
		if (key.operation === "sequential-image-set") expect(wording).toContain("fixture-verified");
		else {
			expect(wording).toContain("recording-provider fixtures");
			if (key.model !== "doubao-seedream-5-0" || key.operation !== "text-to-image") {
				expect(wording).toContain("doubao-seedream-5-0 text-to-image");
				expect(wording).toContain("minimax-h3-image");
				expect(wording).toContain("This operation was not tested individually.");
			}
		}
		expect<unknown>(supplied.body).toEqual({
			...omitted.body,
			metadata: { ...omitted.body.metadata, optimize_prompt_options: setting },
		});
		if (key.operation === "sequential-image-set")
			expect(supplied.body).toMatchObject({
				n: 2,
				metadata: {
					sequential_image_generation: "auto",
					sequential_image_generation_options: { max_images: 2 },
				},
			});
		const review = createImageReview(
			{
				provider: "toapis",
				operation: row.references ? "edit" : "generate",
				references: row.references ? [ref] : [],
			},
			supplied,
		);
		expect(review.outgoing.body).toMatchObject({ metadata: { optimize_prompt_options: setting } });
		expect(JSON.stringify(review.outgoing)).not.toContain("private.png");
		for (const value of ["fast", "Standard", {}, setting, null, 1, true, ["standard"]])
			expect(check({ [wire]: value }).ok).toBe(false);
		for (const alias of ["optimize_prompt_options", `${wire}.mode`, "metadata.mode"])
			expect(check({ [alias]: "standard" }).ok).toBe(false);
		const metadata = supplied.body.metadata ?? {};
		for (const value of [
			"standard",
			null,
			[],
			{},
			{ mode: "fast" },
			{ mode: 1 },
			{ mode: ["standard"] },
			{ mode: "standard", extra: true },
		])
			expect(
				validateBody(
					schemas.metadata,
					{ ...metadata, optimize_prompt_options: value },
					toapisRules,
					key,
				),
			).not.toEqual([]);
		const stale = {
			...schemas.metadata,
			catalog: { ...schemas.metadata.catalog, sha256: "f".repeat(64) },
		};
		expect(validateBody(stale, metadata, toapisRules, key)).not.toEqual([]);
		for (const target of [
			{ ...key, model: "doubao-seedream-4-0" },
			{ ...key, operation: "image-layer-decomposition" },
		])
			expect(validateBody(schemas.metadata, metadata, toapisRules, target)).not.toEqual([]);
	});

test("only the three Seedream 5.0 operations offer web search, in the verified nested object class", () => {
	const offered = toapisQueueRows().filter((row) => row.fields.some(({ wire }) => wire === search));
	expect(offered.map(({ key }) => [key.model, key.operation])).toEqual([
		["doubao-seedream-5-0", "text-to-image"],
		["doubao-seedream-5-0", "reference-image-edit"],
		["doubao-seedream-5-0", "sequential-image-set"],
	]);
	expect(offered[0].fields.find(({ wire }) => wire === search)).toEqual({
		wire: search,
		kind: "enum",
		values: ["web_search"],
		optional: true,
	});
	expect(optionClass({ field: search, kind: "enum", domain: {} })).toBe("nested object");
	expect(seedream50Page.fields.find(({ wire }) => wire === search)?.gap).toMatchObject({
		state: "pending",
	});
});

const tool = { type: "web_search" };
const searchRequest = {
	method: "POST" as const,
	url: "https://api.toapis.com/v1/images/generations" as const,
	body: {
		model: "doubao-seedream-5-0",
		prompt: "Morning light",
		size: "3:4",
		n: 1,
		disable_nsfw: false,
		metadata: { resolution: "2K", tools: [tool], output_format: "png" },
	},
};

test("Seedream search needs a single web_search object and the exact text request", () => {
	const [row, edit] = toapisQueueRows([seedream50Page]);
	const { key } = row;
	const schemas = toapisSchemas(row, seedream50Page);
	const request = searchRequest;
	const { metadata } = request.body;
	expect(validDerivedBody(key, schemas, request)).toBeTrue();
	expect(schemas.metadata.catalog.schema.properties).toMatchObject({
		tools: { type: "array", minItems: 1, maxItems: 1, items: { type: "object" } },
	});
	for (const tools of [
		"web_search",
		null,
		tool,
		[],
		[tool, tool],
		[null],
		["web_search"],
		[{}],
		[{ type: "image_search" }],
		[{ type: ["web_search"] }],
		[{ ...tool, extra: true }],
	])
		expect(validateBody(schemas.metadata, { ...metadata, tools }, toapisRules, key)).not.toEqual(
			[],
		);
	const changes: Record<string, unknown>[] = [
		{ n: 2 },
		{ image_urls: ["https://images.example.com/one.png"] },
		{ metadata: { ...metadata, sequential_image_generation: "auto" } },
		{ metadata: { ...metadata, sequential_image_generation_options: { max_images: 2 } } },
	];
	for (const change of changes)
		expect(
			validDerivedBody(key, schemas, { ...request, body: { ...request.body, ...change } }),
		).toBeFalse();
	for (const operation of ["reference-image-edit", "sequential-image-set"] as const)
		expect(validDerivedBody({ ...key, operation }, schemas, request)).toBeFalse();
	// An edit on the same pin accepts references. It cannot broaden this search request.
	const { top } = toapisSchemas(edit, seedream50Page);
	expect(
		validDerivedBody(
			key,
			{ ...schemas, top },
			{
				...request,
				body: { ...request.body, image_urls: ["https://images.example.com/one.png"] },
			},
		),
	).toBeFalse();
	const other = { ...key, route: "POST /v1/videos/generations" } as const;
	expect(validDerivedBody(other, schemas, request)).toBeFalse();
});

test("Seedream text requires matching search evidence even when search is omitted", () => {
	const [row] = toapisQueueRows([seedream50Page]);
	const schemas = toapisSchemas(row, seedream50Page);
	const prior = "d18e46bb8782f56e10e99a7bcff4c22a4b8c0d4213e20c3d606b64a8ebb99b07";
	const stale = (part: typeof schemas.top, sha256 = "f".repeat(64)) => ({
		...part,
		catalog: { ...part.catalog, sha256 },
	});
	const withdrawn = structuredClone(schemas);
	const properties = withdrawn.metadata.catalog.schema.properties as Record<string, unknown>;
	delete properties.tools;
	const plain = buildToapisDerivedTemplate(row, createDerivedDraft(row, "Morning light"));
	for (const request of [plain, searchRequest]) {
		for (const changed of [
			withdrawn,
			{ ...schemas, top: stale(schemas.top) },
			{ ...schemas, metadata: stale(schemas.metadata) },
			{ top: stale(schemas.top), metadata: stale(schemas.metadata) },
			{ top: stale(schemas.top), metadata: stale(withdrawn.metadata) },
			{ top: stale(schemas.top, prior), metadata: stale(schemas.metadata, prior) },
			{ top: stale(schemas.top, prior), metadata: stale(withdrawn.metadata, prior) },
		])
			expect(validDerivedBody(row.key, changed, request)).toBeFalse();
	}
});

test("Seedream requires the operation shape and tool schema even when search is omitted", () => {
	const [text, edit, series] = toapisQueueRows([seedream50Page]);
	const urls = Array.from({ length: 14 }, (_, i) => `https://images.example.com/${i}.png`);
	for (const row of [edit, series]) {
		const schemas = toapisSchemas(row, seedream50Page);
		const loose = structuredClone(schemas);
		const props = loose.metadata.catalog.schema.properties as Record<string, unknown>;
		props.tools = { ...(props.tools as object), maxItems: 2 };
		const set = row === series;
		for (const search of [true, false]) {
			const { tools, ...plain } = searchRequest.body.metadata;
			const request = (n: number, count?: number) => ({
				...searchRequest,
				body: {
					...searchRequest.body,
					n,
					...(count !== undefined && { image_urls: urls.slice(0, count) }),
					metadata: {
						...plain,
						...(search && { tools }),
						...(set && {
							sequential_image_generation: "auto",
							sequential_image_generation_options: { max_images: n },
						}),
					},
				},
			});
			const valid = set ? request(2, 13) : request(1, 14);
			expect(validDerivedBody(row.key, schemas, valid)).toBeTrue();
			expect(validDerivedBody(row.key, loose, valid)).toBeFalse();
			expect(validDerivedBody(row.key, schemas, request(set ? 2 : 1, 0))).toBeFalse();
			expect(validDerivedBody(row.key, schemas, set ? request(3, 13) : request(1))).toBeFalse();
			if (set) expect(validDerivedBody(row.key, schemas, request(15))).toBeTrue();
			for (const other of [text, edit, series])
				if (other !== row) expect(validDerivedBody(other.key, schemas, valid)).toBeFalse();
		}
	}
});
