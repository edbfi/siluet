import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ledger from "../../docs/media-catalog.v1.json";
import { frameBounds } from "../../src/lib/server/providers/poyo/catalog/frames/bounds";
import { statedFrames } from "../../src/lib/server/providers/poyo/catalog/frames/stated-frames";
import { outputNotes } from "../../src/lib/server/providers/poyo/catalog/outputs";
import {
	reviewedFieldExclusions,
	reviewedOverrides,
} from "../../src/lib/server/providers/poyo/catalog/overrides";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import {
	compactVideoCells,
	expandVideoComposerRows,
	type TabulatedVideoComposer,
} from "../../src/lib/shared/media-catalog/video-cells-projection";
import {
	type VideoProjection,
	type VideoQueueRow,
	videoQueueRows,
} from "../../src/lib/shared/media-catalog/video-queue";
import {
	buildDerivedVideoBody,
	createDerivedVideoDraft,
	selectableValue,
	validateDerivedVideoDraft,
} from "../../src/lib/shared/video-studio/derived-video";
import { formDims, type PriceForm, priceFormFor } from "../pricing/providers/poyo/forms";
import { modelPages, modelPageUrl, shapeQuote } from "./bind-pages";
import { coverage } from "./coverage";
import {
	type DerivedRow,
	deriveRow,
	deriveRows,
	type LedgerRow,
	pinned,
	type RowSources,
} from "./derive";
import { frameCells, holdSentences, holds, liftedExample } from "./holds";
import { pickerRows, reviewOnlyReason } from "./picker";
import { guidePages } from "./providers/poyo/row-sources";
import {
	composerRow,
	queueProjection,
	queueRow,
	renderToapisVideoComposer,
	renderVideoComposer,
	renderVideoQueue,
	toapisVideoComposerPath,
	videoComposerPath,
	videoQueuePath,
} from "./queue";
import { priceBinding, queueField } from "./queue-build";
import { kling21Host, klingO3Guide } from "./sources/first-frame-pages.json";
import catalogSource from "./sources/poyo-51e1b35.json";
import { queueRowOffered, verifiedOptions } from "./verified";

const rows = deriveRows();
const row = (model: string) => rows.find((candidate) => candidate.model === model) as DerivedRow;
const projection = queueProjection(rows);
const queued = projection.rows.filter((entry) => entry.key.operation === "text-to-video");
const derive = (model: string, changes: Partial<RowSources>) =>
	deriveRow(
		ledger.providers.poyo.rows.find((candidate) => candidate.ids.includes(model)) as LedgerRow,
		model,
		catalogSource.entries.find((entry) => entry.model_id === model) as never,
		{ ...pinned, ...changes },
	);

test("Kling 2.5 Turbo Pro offers all three ratios only on text", () => {
	const model = "kling-2.5-turbo-pro";
	const source = row(model);
	const built = queued.find((entry) => entry.key.model === model);
	if (!built) throw new Error(model);
	expect(built.cells).toMatchObject({
		fields: ["aspect_ratio"],
		offered: ["16:9", "9:16", "1:1"].map((aspect_ratio) => ({ aspect_ratio })),
		held: [],
	});
	const composer = videoQueueRows.find((entry) => entry.key.model === model);
	if (!composer) throw new Error(model);
	expect(createDerivedVideoDraft(composer).options).toEqual({ aspect_ratio: "16:9", duration: 5 });
	expect(projection.rows.filter((entry) => entry.key.model === model)).toEqual([built]);
	for (const op of source.operations.filter((op) => op !== "text-to-video")) {
		expect(frameCells(source, op)).toEqual({ fields: [], cells: [{ cell: {}, aliases: {} }] });
	}
});

test("Kling 2.5 Turbo Pro text requires both reviewed schemas, both Poyo.ai pages and Kling's guide", () => {
	const model = "kling-2.5-turbo-pro";
	const source = row(model);
	const text = "text-to-video";
	const { input, spec } = pinned.models[model];
	for (const url of [
		"https://poyo.ai/models/kling-2-5-turbo-pro/llms.txt",
		"https://docs.poyo.ai/api-manual/video-series/kling-2-5-turbo-pro.md",
		"https://kling.ai/document-api/api/video/2-5-turbo/text-to-video.md",
	]) {
		const pages = { ...pinned.pages };
		pages[url] = { ...pages[url], sha256: "stale" };
		expect(typeof queueRow(derive(model, { pages }), text)).toBe("string");
		expect(typeof queueRow(source, text, { pages: guidePages.filter((p) => p.url !== url) })).toBe(
			"string",
		);
	}
	for (const stale of [
		{ ...source, catalog: "stale" },
		{ ...source, rest: "stale" },
		{ ...source, spec: "/wrong.json" },
		derive(model, { manifest: { ...pinned.manifest, [spec]: "changed" } }),
		derive(model, {
			schemas: { ...pinned.schemas, [input]: { ...pinned.schemas[input], title: "changed" } },
		}),
		...["catalog", "rest"].map((side) =>
			derive(model, {
				rules: pinned.rules.filter((rule) => rule.model !== model || rule.source !== side),
			}),
		),
		// Even a substring present on both pages cannot replace the reviewed description.
		derive(model, {
			rules: pinned.rules.map((rule) =>
				rule.model === model ? { ...rule, quote: "Optional" } : rule,
			),
		}),
	])
		expect(typeof queueRow(stale, text)).toBe("string");
	const bounds = frameBounds.map((bound) =>
		bound.model === model ? { ...bound, ratios: ["16:9"] } : bound,
	);
	expect(typeof queueRow(source, text, { records: { bounds } })).toBe("string");
});

test("Seedance 2.6 text requires both schemas, the manual and the 720p grid", () => {
	const model = "seedance-2.6";
	const text = "text-to-video";
	const source = row(model);
	const { input, spec } = pinned.models[model];
	const built = queueRow(source, text);
	if (typeof built === "string") throw new Error(built);
	expect(built.cells?.offered).toEqual(
		["auto", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"].map((aspect_ratio) => ({
			aspect_ratio,
			resolution: "720p",
		})),
	);
	expect(built.cells?.held).toHaveLength(14);
	const manual = "https://docs.poyo.ai/api-manual/video-series/seedance-2-6.md";
	const grid = "https://docs.byteplus.com/docs/en/modelark/create-video-generation-task-api.md";
	const remaining = { ...pinned.pages };
	delete remaining[grid];
	for (const result of [
		queueRow({ ...source, catalog: "stale" }, text),
		queueRow({ ...source, rest: "stale" }, text),
		queueRow(derive(model, { manifest: { ...pinned.manifest, [spec]: "changed" } }), text),
		queueRow(
			derive(model, {
				schemas: { ...pinned.schemas, [input]: { ...pinned.schemas[input], title: "changed" } },
			}),
			text,
		),
		queueRow(derive(model, { pages: remaining }), text),
		...[manual, grid].map((url) =>
			queueRow(source, text, { pages: guidePages.filter((p) => p.url !== url) }),
		),
		queueRow(source, text, { records: { bounds: [] } }),
		queueRow(source, text, { records: { stated: [] } }),
	])
		expect(typeof result).toBe("string");
});

const manualUrl = (slug: string) => `https://docs.poyo.ai/api-manual/video-series/${slug}.md`;
test.each(["flux-3.1/text-to-video", "flux-3.1-fast/text-to-video"])(
	"%s Auto requires its own bound, both inputs and the four reviewed pages",
	(model) => {
		const text = "text-to-video";
		const source = row(model);
		const built = queueRow(source, text);
		if (typeof built === "string" || !built.cells) throw Error(model);
		expect(built.cells.offered).toContainEqual({ aspect_ratio: "auto", resolution: "720p" });
		const fixed = built.cells.offered.filter((cell) => cell.aspect_ratio !== "auto");
		const fixedOnly = (result: ReturnType<typeof queueRow>) => {
			if (typeof result === "string") throw Error(result);
			expect(result.cells?.offered).toEqual(fixed);
			expect(result.fields).toEqual(built.fields);
			expect(result.contract).not.toBe(built.contract);
		};
		const maker = [
			"https://docs.bfl.ml/flux_3_1/flux31_video_overview.md",
			"https://docs.bfl.ml/api-reference/utility/generate-a-video-with-flux-3-1.md",
		];
		const page = modelPageUrl("flux-3-1");
		const stale = "0".repeat(64);
		for (const url of [manualUrl("flux-3-1"), page, ...maker]) {
			const { [url]: found, ...rest } = pinned.pages ?? {};
			for (const pages of [rest, { ...rest, [url]: { ...found, sha256: stale } }]) {
				const derived = derive(model, { pages });
				expect(derived.textAuto).toBeUndefined();
				const result = queueRow(derived, text);
				// The model page also proves one output.
				if (url === page) expect(result).toBe("no evidence of one output");
				else fixedOnly(result);
			}
			for (const pages of [
				guidePages.filter((p) => p.url !== url),
				guidePages.map((p) => (p.url === url ? { ...p, sha256: stale } : p)),
			])
				fixedOnly(queueRow(source, text, { pages }));
		}
		const { input } = pinned.models[model];
		const models = { ...pinned.models };
		delete models[model];
		const entry = catalogSource.entries.find(({ model_id }) => model_id === model);
		if (!entry) throw Error(model);
		const ledgerRow = ledger.providers.poyo.rows.find(({ ids }) =>
			ids.includes(model),
		) as LedgerRow;
		const changed = { ...entry.input_schema, title: "changed" };
		const route = "POST /wrong";
		const spec = "/api-manual/video-series/flux-3.json";
		for (const derived of [
			deriveRow({ ...ledgerRow, route }, model, entry as never, pinned),
			derive(model, { models: { ...pinned.models, [model]: { input, spec } } }),
		])
			expect(derived.textAuto).toBeUndefined();
		for (const derived of [
			{ ...source, route },
			{ ...source, spec },
			deriveRow(ledgerRow, model, { ...entry, input_schema: changed } as never, pinned),
			derive(model, { models }),
			derive(model, {
				schemas: { ...pinned.schemas, [input]: { ...pinned.schemas[input], title: "changed" } },
			}),
			{ ...source, catalog: stale },
			{ ...source, rest: null },
		])
			fixedOnly(queueRow(derived, text));
		expect(queueRow(deriveRow(ledgerRow, model, undefined, pinned), text)).toBe(
			"not in the pinned catalog",
		);
		expect(queueRow({ ...source, rest: stale }, text)).toBe("video guide needs review");
		const own = frameBounds.find((bound) => bound.model === model);
		if (!own) throw Error(model);
		expect(own.sources.map(({ url }) => url)).toEqual(maker);
		for (const bounds of [
			frameBounds.filter((bound) => bound.model !== model),
			[{ ...own, operations: ["first-frame-to-video"] }],
			[{ ...own, edge: own.edge + 1 }],
			[{ ...own, area: own.area + 1 }],
			...own.sources.map((lost) => [{ ...own, sources: own.sources.filter((s) => s !== lost) }]),
		])
			fixedOnly(queueRow(source, text, { records: { bounds } }));
	},
);

const bytePlusGrid =
	"https://docs.byteplus.com/docs/en/modelark/create-video-generation-task-api.md";
test.each([
	["seedance-2.5-flash", "seedance-2-5-flash", "auto"],
	["seedance-2-fast", "seedance-2", "1:1"],
	["seedance-2-mini", "seedance-2-mini", "1:1"],
])("%s text loses only Auto when its evidence changes", (model, slug, start) => {
	const text = "text-to-video";
	const source = row(model);
	const starts = (item: ReturnType<typeof queueRow>) => {
		if (typeof item === "string") throw new Error(item);
		return Object.fromEntries(item.fields.map(({ wire, preselect }) => [wire, preselect]));
	};
	const built = queueRow(source, text);
	if (typeof built === "string") throw new Error(built);
	expect(built.cells?.offered).toHaveLength(14);
	expect(built.cells?.held).toEqual([]);
	expect(starts(built)).toMatchObject({ aspect_ratio: start, resolution: "720p" });
	const fixed = built.cells?.offered.filter((cell) => cell.aspect_ratio !== "auto") ?? [];

	const { input } = pinned.models[model];
	const changed = { ...pinned.schemas[input], title: "changed" };
	const models = { ...pinned.models };
	delete models[model];
	const stale = "0".repeat(64);
	const pages = pinned.pages ?? {};
	const pageUrl = modelPageUrl(slug);
	const own = frameBounds.filter((bound) => bound.model === model);
	expect(own).toHaveLength(2);
	for (const result of [
		queueRow(derive(model, { models }), text),
		queueRow(derive(model, { schemas: { ...pinned.schemas, [input]: changed } }), text),
		// Flash's manual also carries its reference note, whose own guard rejects a changed page.
		...[...(start === "auto" ? [] : [manualUrl(slug)]), bytePlusGrid].flatMap((url) => {
			const { [url]: found, ...rest } = pages;
			return [rest, { ...rest, [url]: { ...found, sha256: stale } }].map((pages) =>
				queueRow(derive(model, { pages }), text),
			);
		}),
		...[pageUrl, manualUrl(slug), bytePlusGrid].flatMap((url) => [
			queueRow(source, text, { pages: guidePages.filter((guide) => guide.url !== url) }),
			queueRow(source, text, {
				pages: guidePages.map((guide) => (guide.url === url ? { ...guide, sha256: stale } : guide)),
			}),
		]),
		queueRow(source, text, {
			records: { bounds: own.map((bound) => ({ ...bound, sources: [] })) },
		}),
		// Fast's limit to 480p and 720p binds this schema too, so there the whole key holds.
		...(model === "seedance-2-fast" ? [] : [queueRow({ ...source, catalog: "stale" }, text)]),
	]) {
		if (typeof result === "string") throw new Error(result);
		expect(result.cells?.offered).toEqual(fixed);
		expect(result.cells?.held.map(({ cell }) => cell)).toEqual([
			{ aspect_ratio: "auto", resolution: "480p" },
			{ aspect_ratio: "auto", resolution: "720p" },
		]);
		if (start !== "auto") expect(starts(result)).toEqual(starts(built));
	}
	// The same model page proves one output, so deriving against a changed page holds the whole key.
	const { [pageUrl]: found, ...rest } = pages;
	expect(
		queueRow(derive(model, { pages: { ...rest, [pageUrl]: { ...found, sha256: stale } } }), text),
	).toBe("no evidence of one output");
});

test("a changed catalog schema holds an operation instead of reopening its excluded values", () => {
	const reopened = (operation: string) => {
		const model = "seedance-2-fast";
		const current = queueRow(row(model), operation as "text-to-video");
		if (typeof current === "string") throw new Error(current);
		expect(JSON.stringify(current)).not.toContain("1080p");
		return queueRow({ ...row(model), catalog: "stale" }, operation as "text-to-video");
	};
	for (const operation of row("seedance-2-fast").operations)
		expect([operation, reopened(operation)]).toEqual([
			operation,
			"reviewed limits need a new schema review",
		]);
	// Every reviewed limit on a row that queues fails closed the same way.
	let protectedOperations = 0;
	for (const { model, operation } of [...reviewedOverrides, ...reviewedFieldExclusions]) {
		const source = row(model);
		if (typeof queueRow(source, operation as "text-to-video") === "string") continue;
		const changed = queueRow({ ...source, catalog: "stale" }, operation as "text-to-video");
		expect([model, operation, typeof changed]).toEqual([model, operation, "string"]);
		protectedOperations++;
	}
	expect(protectedOperations).toBeGreaterThan(0);
	// This exclusion was also reviewed against the published schema.
	expect(queueRow({ ...row("kling-4.0-image"), rest: "stale" }, "text-to-image")).toBe(
		"reviewed limits need a new schema review",
	);
	// A model that left the catalog says so instead of asking for another review.
	for (const [model, operation] of [
		["nano-banana-2", "text-to-image"],
		["seedance-2.5-flash", "text-to-video"],
		["seedance-2-fast", "text-to-video"],
		["seedance-2-mini", "text-to-video"],
	] as const) {
		const missing = { ...row(model), catalog: null, pending: ["not in the pinned catalog"] };
		expect([model, queueRow(missing, operation)]).toEqual([model, "not in the pinned catalog"]);
	}
});

test.each([
	["seedance-2", "first-frame-to-video", "seedance-2"],
	["seedance-2", "first-and-last-frame-to-video", "seedance-2"],
	["seedance-2-fast", "first-frame-to-video", "seedance-2"],
	["seedance-2-fast", "first-and-last-frame-to-video", "seedance-2"],
	["seedance-2-mini", "first-frame-to-video", "seedance-2-mini"],
	["seedance-2-mini", "first-and-last-frame-to-video", "seedance-2-mini"],
] as const)(
	"%s %s loses only Auto when a guide or the published schema changes",
	(model, operation, slug) => {
		const source = row(model);
		const built = queueRow(source, operation);
		if (typeof built === "string") throw new Error(built);
		const cells = (item: typeof built, auto: boolean) =>
			item.cells?.offered.filter((cell) => (cell.aspect_ratio === "auto") === auto);
		const start = (item: typeof built) =>
			Object.fromEntries(item.fields.map(({ wire, preselect }) => [wire, preselect]));
		expect(cells(built, true)).toHaveLength(2);
		const standardPair = model === "seedance-2" && operation === "first-and-last-frame-to-video";
		expect(cells(built, false)).toHaveLength(standardPair ? 15 : 12);
		expect(start(built)).toMatchObject({
			aspect_ratio: "1:1",
			resolution: standardPair ? "1080p" : "720p",
		});
		if (standardPair) {
			const changed = frameBounds.map((bound) =>
				bound.model === model && bound.operations?.includes(operation)
					? { ...bound, edge: bound.edge - 1 }
					: bound,
			);
			for (const bounds of [[], changed]) {
				const withdrawn = queueRow(source, operation, { records: { bounds } });
				if (typeof withdrawn === "string") throw new Error(withdrawn);
				expect(cells(withdrawn, true)).toEqual([]);
				expect(cells(withdrawn, false)).toEqual(cells(built, false));
			}
		}
		const stale = "0".repeat(64);
		const sources = [
			manualUrl(slug),
			bytePlusGrid,
			"https://docs.dev.runwayml.com/api.md",
			"https://docs.dev.runwayml.com/assets/inputs.md",
		];
		const pages = pinned.pages ?? {};
		for (const url of sources) {
			const { [url]: found, ...rest } = pages;
			const changed = [
				queueRow(source, operation, { pages: guidePages.filter((guide) => guide.url !== url) }),
				queueRow(source, operation, {
					pages: guidePages.map((guide) =>
						guide.url === url ? { ...guide, sha256: stale } : guide,
					),
				}),
				queueRow(derive(model, { pages: rest }), operation),
				queueRow(
					derive(model, { pages: { ...rest, [url]: { ...found, sha256: stale } } }),
					operation,
				),
			];
			for (const result of changed) {
				if (typeof result === "string") throw new Error(`${url}: ${result}`);
				expect([url, cells(result, true)]).toEqual([url, []]);
				expect(cells(result, false)).toEqual(cells(built, false));
				expect(start(result)).toEqual(start(built));
				expect(result.contract).not.toBe(built.contract);
			}
		}
		// A changed published schema removes Auto alone. A changed catalog schema holds the operation,
		// because its frame roles and reviewed limits bind it too.
		const { input } = pinned.models[model];
		const models = { ...pinned.models };
		delete models[model];
		const retitled = { ...pinned.schemas[input], title: "changed" };
		for (const changes of [{ models }, { schemas: { ...pinned.schemas, [input]: retitled } }]) {
			const result = queueRow(derive(model, changes), operation);
			if (typeof result === "string") throw new Error(result);
			expect(cells(result, true)).toEqual([]);
			expect(cells(result, false)).toEqual(cells(built, false));
			expect(start(result)).toEqual(start(built));
		}
		const entry = catalogSource.entries.find(({ model_id }) => model_id === model);
		if (!entry) throw new Error(model);
		const moved = deriveRow(
			ledger.providers.poyo.rows.find(({ ids }) => ids.includes(model)) as LedgerRow,
			model,
			{ ...entry, input_schema: { ...entry.input_schema, title: "changed" } } as never,
			pinned,
		);
		expect(queueRow(moved, operation)).toBe(
			model === "seedance-2-fast" ? "reviewed limits need a new schema review" : "role not quoted",
		);
	},
);

test("Seedance 2.5 Auto binds the actual input schemas and preserves shared source holds", () => {
	const model = "seedance-2.5";
	const { input } = pinned.models[model];
	const entry = catalogSource.entries.find((entry) => entry.model_id === model);
	if (!entry) throw Error("Missing Seedance 2.5");
	const newCatalog = deriveRow(
		ledger.providers.poyo.rows.find(({ ids }) => ids.includes(model)) as LedgerRow,
		model,
		{ ...entry, input_schema: { ...entry.input_schema, title: "changed" } } as never,
		pinned,
	);
	const changed = derive(model, {
		schemas: { ...pinned.schemas, [input]: { ...pinned.schemas[input], title: "changed" } },
	});
	const lost = (url: string) => {
		const { [url]: _, ...pages } = pinned.pages ?? {};
		return derive(model, { pages });
	};
	for (const source of [newCatalog, changed, lost(bytePlusGrid)]) {
		const result = queueRow(source, "text-to-video");
		if (typeof result === "string") throw Error(result);
		expect(result.cells?.offered.some((cell) => cell.aspect_ratio === "auto")).toBeFalse();
	}
	expect(queueRow(lost(modelPageUrl("seedance-2-5")), "text-to-video")).toBe(
		"no evidence of one output",
	);
	expect(() => lost(manualUrl("seedance-2.5"))).toThrow(/aspect_ratio override/);
});

test("Auto stays held on Seedance reference keys and on Kling 4.5 Preview", () => {
	const media = ["reference-to-video"];
	for (const [model, operations] of [
		["seedance-2", media],
		["kling-4.5-preview", ["text-to-video"]],
		["seedance-2-fast", media],
		["seedance-2-mini", media],
	] as const)
		for (const operation of operations) {
			const built = queueRow(row(model), operation as "text-to-video");
			if (typeof built === "string") throw new Error(built);
			expect(built.cells?.offered.some((cell) => cell.aspect_ratio === "auto")).toBe(false);
			expect(built.cells?.held.some(({ cell }) => cell.aspect_ratio === "auto")).toBe(true);
		}
});

test("HappyWan requires both branches of the reviewed duration and the exact operation evidence", () => {
	const model = "happywan";
	const { input, spec } = pinned.models[model];
	const schema = structuredClone(pinned.schemas[input]);
	const { duration } = schema.properties as { duration: { anyOf: unknown[]; default: number } };
	expect(duration).toMatchObject({
		anyOf: [
			{ type: "integer", minimum: 2, maximum: 45 },
			{ type: "integer", enum: [-1] },
		],
		default: 5,
	});
	duration.anyOf.pop();
	const pages = { ...pinned.pages };
	delete pages["https://poyo.ai/models/happywan/llms.txt"];
	for (const changes of [
		{ pages },
		{ manifest: { ...pinned.manifest, [spec]: "changed" } },
		{ schemas: { ...pinned.schemas, [input]: schema } },
	]) {
		const changed = derive(model, changes);
		for (const op of [
			"text-to-video",
			"first-frame-to-video",
			"first-and-last-frame-to-video",
			"reference-to-video",
		] as const)
			expect(typeof queueRow(changed, op)).toBe("string");
	}
});

test("Kling 4.5 Preview binds both schemas, the exact manual and one output per generation mode", () => {
	const model = "kling-4.5-preview";
	const modes = ["text-to-video", "first-frame-to-video", "first-and-last-frame-to-video"] as const;
	const { input, spec } = pinned.models[model];
	const manual = "https://docs.poyo.ai/api-manual/video-series/kling-4-5-preview.md";
	const url = modelPageUrl("kling-4-5-preview");
	const page = pinned.pages?.[url];
	if (!page) throw new Error(url);
	const missing = (url: string) => {
		const pages = { ...pinned.pages };
		delete pages[url];
		return derive(model, { pages });
	};
	const badFrames = derive(model, {
		pages: {
			...pinned.pages,
			[url]: {
				...page,
				outputSchema: { sha256: page.sha256, problems: [], frames: ["more than one output"] },
			},
		},
	});
	const original = row(model);
	expect(Object.keys(original.counts ?? {}).sort()).toEqual([...modes].sort());
	const changes = [
		{ ...original, catalog: "stale" },
		{ ...original, rest: "stale" },
		{ ...original, route: "POST /another" },
		missing(url),
		missing(manual),
		derive(model, { manifest: { ...pinned.manifest, [spec]: "stale" } }),
		derive(model, {
			schemas: { ...pinned.schemas, [input]: { ...pinned.schemas[input], title: "stale" } },
		}),
	];
	for (const mode of modes) {
		expect(original.examples?.[mode]).toBe("mp4");
		expect(original.counts?.[mode]).toBeNull();
		const item = queueRow(original, mode);
		if (typeof item === "string") throw new Error(item);
		const frames = mode !== "text-to-video";
		expect(item).toMatchObject({
			d4: { d4: "closed-absent", closedBy: "both" },
			prompt: { min: 1, max: 52000, maxBytes: 208000 },
			save: { seconds: 45, basis: "provider" },
		});
		expect(!!item.prompt.optional).toBe(frames);
		expect(Object.fromEntries(item.fields.map(({ wire, preselect }) => [wire, preselect]))).toEqual(
			frames
				? { duration: 10, resolution: "480p" }
				: { aspect_ratio: "16:9", duration: 10, resolution: "1080p" },
		);
		if (frames) {
			expect(item).toMatchObject({ following: true, localFrames: true });
			expect(item.cells?.offered).toEqual([{ resolution: "480p" }]);
			expect(item.frames?.map(({ role }) => role)).toEqual(
				mode === "first-frame-to-video" ? ["start"] : ["start", "end"],
			);
		} else {
			const both = ["16:9", "9:16", "1:1", "4:3", "3:4"];
			expect(item.cells?.offered).toEqual([
				...both.flatMap((aspect_ratio) =>
					["480p", "1080p"].map((resolution) => ({ aspect_ratio, resolution })),
				),
				{ aspect_ratio: "21:9", resolution: "480p" },
			]);
		}
		for (const altered of changes) expect(typeof queueRow(altered, mode)).toBe("string");
		expect(typeof queueRow(badFrames, mode)).toBe(mode === "text-to-video" ? "object" : "string");
	}
});

test("HappyWan cannot fall back to Adaptive when the fixed frame evidence changes", () => {
	const happy = row("happywan");
	const operation = "first-frame-to-video";
	const stated = statedFrames.map((frame) =>
		frame.models.includes(happy.model) && frame.tier === "1080p" && frame.ratio === "21:9"
			? { ...frame, width: 1920 }
			: frame,
	);
	for (const records of [{ explicit: [] }, { stated }])
		expect(typeof queueRow(happy, operation, { records })).toBe("string");
});

describe("one output per request: per-row model-page evidence", () => {
	const pages = pinned.pages ?? {};
	const notes = outputNotes.filter((note) => note.operation === "text-to-video");
	test("62 model-page entries on 39 pages, plus five text notes from the HappyWan, Muse, PixVerse and Seedance manuals", () => {
		const entries = Object.entries(modelPages).flatMap(([slug, { models }]) =>
			models.map((model) => ({ url: modelPageUrl(slug), model })),
		);
		// Seedance 1.5 Pro's page and note left at its retirement (31c3c39). MAGI-2's, Kling 3.0's,
		// 3.0 Turbo's, O3's and 4.0's pages bind their ten IDs (2026-12-10).
		expect(Object.keys(modelPages)).toHaveLength(39);
		// G8 T6 adds the six frame-only IDs the pages also document (Flux 3's and Wan's image IDs),
		// and G8b the three Wan reference IDs. The Kling 2.1, 2.5 Turbo Pro, 2.6, Hailuo 02 and
		// Hailuo 2.3 pages add seven IDs, Kling 2.1's two frame-only. The MAGI-2, Kling 3.0, 3.0
		// Turbo, O3 and 4.0 pages add ten. Veo 3.1 Fast's and Quality's entries and notes left at their
		// retirement (2026-12-10); the Veo 3.1 page binds Lite alone.
		expect(entries).toHaveLength(62);
		expect(notes).toHaveLength(53);
		for (const { url, model } of entries) {
			const section = pages[url]?.outputs[model]?.["text-to-video"];
			// G8 also records the frame modes' verdict where the page's rows take frame operations.
			expect(pages[url]?.outputSchema).toMatchObject({
				sha256: pages[url]?.sha256,
				problems: [],
			});
			expect(pages[url]?.outputSchema?.frames ?? []).toEqual([]);
			// H3 Max's text keeps its shipped path, and a frame-only or reference-only ID takes its own
			// mode's notes alone.
			if (model === "h3-max" || !row(model).operations.includes("text-to-video")) {
				expect(notes.some((note) => note.model === model)).toBe(false);
				continue;
			}
			const note = notes.find((candidate) => candidate.model === model);
			expect(note?.shape).toBe(shapeQuote);
			expect(section).toContain(note?.quote as string);
			expect(section).toContain(shapeQuote);
			expect(note?.quote).toMatch(/^"files": \[\s*\{[^\]]*"file_type": "video"\s*\}\s*\]$/);
			expect(row(model).counts?.["text-to-video"]).toBeNull();
		}
	});
	test("h3-max keeps its shipped text path; its frame and reference operations derive with their own notes (G8, G8b)", () => {
		expect(row("h3-max").counts).toEqual({
			"first-frame-to-video": null,
			"first-and-last-frame-to-video": null,
			"reference-to-video": null,
		});
		expect(row("h3-max").outputPending).toBeUndefined();
		expect(pages[modelPageUrl("minimax-h3-max")]?.outputs["h3-max"]).toBeDefined();
		expect(
			outputNotes
				.filter((note) => note.model === "h3-max")
				.map(({ operation }) => operation)
				.sort(),
		).toEqual(["first-and-last-frame-to-video", "first-frame-to-video", "reference-to-video"]);
	});
	test("a changed page, a note without shape or a failed or stale verdict leaves the row pending", () => {
		const url = modelPageUrl("wan-3-0");
		const page = pages[url];
		const model = "wan3.0-text-to-video";
		const reason = (changes: Partial<RowSources>) =>
			derive(model, changes).outputPending?.["text-to-video"];
		expect(reason({})).toBeUndefined();
		expect(reason({ pages: { ...pages, [url]: { ...page, sha256: "0".repeat(64) } } })).toBe(
			"no evidence of one output",
		);
		expect(
			reason({
				outputNotes: (pinned.outputNotes ?? []).map((note) =>
					note.model === model ? { ...note, shape: undefined } : note,
				),
			}),
		).toBe("no evidence of one output: the note quotes no response shape from its section");
		expect(
			reason({
				pages: {
					...pages,
					[url]: { ...page, outputSchema: { sha256: page.sha256, problems: ["x"] } },
				},
			}),
		).toBe("no evidence of one output: x");
		expect(
			reason({
				pages: {
					...pages,
					[url]: { ...page, outputSchema: { sha256: "1".repeat(64), problems: [] } },
				},
			}),
		).toBe("no evidence of one output: the page's Output Schema is not checked at its pinned hash");
		const { outputSchema: _, ...unchecked } = page;
		expect(reason({ pages: { ...pages, [url]: unchecked } })).toBe(
			"no evidence of one output: the page's Output Schema is not checked at its pinned hash",
		);
	});
	test("Wan 2.2 Fast's measured Save limit still needs one-output evidence", () => {
		const model = "wan2.2-text-to-video-fast";
		const unbound = derive(model, {
			outputNotes: pinned.outputNotes?.filter((note) => note.model !== model),
		});
		expect(queueRow(unbound, "text-to-video")).toBe("no evidence of one output");
		expect(reviewOnlyReason(unbound)).toBe("Poyo.ai does not document that it returns one video");
	});
	test("the closed-absent rows are evaluated on text-to-video", () => {
		for (const model of [
			"flux-3-max/text-to-video",
			"flux-3.1-fast/text-to-video",
			"flux-3.1/text-to-video",
			"gemini-omni-1.1-flash",
			"gemini-omni-1.2-flash",
			"kling-4.0",
			"kling-4.0-flash",
			"kling-4.5-preview",
			"ltx-2.5-fast",
			"ltx-2.5-pro",
			"pixverse-v6-max",
			"pixverse-v7",
			"seedance-2.5",
			"seedance-2.5-flash",
			"seedance-2.6",
		]) {
			expect(row(model).d4.d4).toBe("closed-absent");
			expect(row(model).counts?.["text-to-video"]).toBeNull();
		}
	});
});

describe("the video queue projection", () => {
	test("every firm row with MP4 evidence queues: booleans and optional seed qualify on wan3.0 (T8), free text on wan2.5 (T9)", () => {
		expect(queued.map((entry) => entry.key.model).sort()).toEqual([
			"flux-3-max/text-to-video",
			"flux-3.1-fast/text-to-video",
			"flux-3.1/text-to-video",
			"flux-3/text-to-video",
			"gemini-omni-1.1-flash",
			"gemini-omni-1.2-flash",
			"grok-imagine-video-1.5",
			"h3-max-turbo",
			// Host documentation sizes their text (2026-12-10).
			"hailuo-02",
			"hailuo-2.3",
			"happy-horse",
			"happy-horse-1.1",
			"happywan",
			"happywan-prime",
			"kling-2.5-turbo-pro",
			"kling-2.6",
			"kling-3.0-turbo/pro",
			"kling-3.0-turbo/standard",
			"kling-3.0/pro",
			"kling-3.0/standard",
			"kling-4.0",
			"kling-4.0-flash",
			"kling-4.5-preview",
			"kling-o3/pro",
			"kling-o3/standard",
			"ltx-2.5-fast",
			"ltx-2.5-pro",
			"magi-2",
			"muse-video-2",
			// Their WebM example holds lifted on documentation (2026-12-10).
			"omni-flash",
			"pixverse-v6-max",
			"pixverse-v7",
			"runway-gen-4.5",
			"seedance-1.0-pro",
			"seedance-2",
			"seedance-2-fast",
			"seedance-2-mini",
			"seedance-2.5",
			"seedance-2.5-flash",
			"seedance-2.6",
			"veo3.1-fast-official",
			"veo3.1-lite",
			"veo3.1-lite-official",
			"veo3.1-quality-official",
			"wan2.2-text-to-video-fast",
			"wan2.5-text-to-video",
			"wan2.6-text-to-video",
			"wan2.7-text-to-video",
			"wan3.0-prime-text-to-video",
			"wan3.0-text-to-video",
		]);
		// Each class makes rows eligible for its own reason.
		const sends = (kind: string) =>
			queued
				.filter((entry) =>
					entry.fields.some((field) => field.kind === kind && field.wire !== "seed"),
				)
				.map((entry) => entry.key.model);
		for (const model of [
			"flux-3/text-to-video",
			"ltx-2.5-pro",
			"pixverse-v6-max",
			"pixverse-v7",
			"seedance-2-mini",
		])
			expect(sends("boolean")).toContain(model);
		for (const model of ["happy-horse", "happy-horse-1.1", "wan2.7-text-to-video"]) {
			expect(sends("boolean")).not.toContain(model);
			const seed = queued
				.find((entry) => entry.key.model === model)
				?.fields.find(({ wire }) => wire === "seed");
			expect(seed).toMatchObject({ kind: "integer", optional: true });
		}
		// G8 reads x-server-validation for the frame modes too, and G8b for reference mode; the edit
		// modes keep it.
		const read = [
			"text-to-video",
			"first-frame-to-video",
			"first-and-last-frame-to-video",
			"reference-to-video",
		];
		for (const model of ["gemini-omni-1.2-flash", "kling-4.0-flash", "ltx-2.5-fast"])
			for (const operation of row(model).operations.filter((op) => !read.includes(op)))
				expect(row(model).operationPending?.[operation]).toEqual([
					"schema uses x-server-validation",
				]);
	});
	test("a held framing default is preselected to an offered value and sent", () => {
		for (const [model, held] of [
			["wan3.0-text-to-video", "adaptive"],
			["wan3.0-prime-text-to-video", "adaptive"],
			["flux-3/text-to-video", "auto"],
			["kling-4.5-preview", "auto"],
		]) {
			const entry = queued.find((candidate) => candidate.key.model === model);
			const ratio = entry?.fields.find(({ wire }) => wire === "aspect_ratio");
			expect([model, ratio?.preselect]).not.toEqual([model, held]);
			expect(ratio?.optional).toBeUndefined();
		}
	});
	test("closed-absent text-to-video projects through queueingD4, omitting the D4 field", () => {
		const closed = queued.filter((entry) => entry.d4.d4 === "closed-absent");
		// The closed-absent rows, after the acknowledgement; MAGI-2 joined on 2026-12-10.
		expect(closed.map((entry) => entry.key.model).sort()).toEqual([
			"flux-3-max/text-to-video",
			"flux-3.1-fast/text-to-video",
			"flux-3.1/text-to-video",
			"gemini-omni-1.1-flash",
			"gemini-omni-1.2-flash",
			"happywan",
			"happywan-prime",
			"kling-4.0",
			"kling-4.0-flash",
			"kling-4.5-preview",
			"ltx-2.5-fast",
			"ltx-2.5-pro",
			"magi-2",
			"muse-video-2",
			"pixverse-v6-max",
			"pixverse-v7",
			"seedance-2.5",
			"seedance-2.5-flash",
			"seedance-2.6",
		]);
		// From G8 closed-absent frame rows queue too, after the same acknowledgement, and from G8b
		// closed-absent reference rows.
		const closedAbsentOther = projection.rows.filter(
			(entry) =>
				entry.d4.d4 === "closed-absent" &&
				entry.key.operation.endsWith("video") &&
				entry.key.operation !== "text-to-video",
		);
		expect(closedAbsentOther.length).toBeGreaterThan(0);
		expect(
			closedAbsentOther.every(
				(entry) =>
					entry.key.operation.includes("frame-to-video") ||
					entry.key.operation === "reference-to-video",
			),
		).toBe(true);
	});
	test("a text-to-video row sends no references and carries its Save limit, prompt and cells", () => {
		for (const entry of queued) {
			expect(entry.references).toBeUndefined();
			expect(entry.gallery).toBeUndefined();
			if (entry.key.model === "wan2.2-text-to-video-fast")
				expect(entry.save).toMatchObject({ basis: "measured", seconds: 5 });
			else expect(entry.save?.basis).toBe("provider");
			expect(entry.prompt.maxBytes).toBeGreaterThanOrEqual(entry.prompt.max);
		}
		const veo = queued.find((entry) => entry.key.model === "veo3.1-lite");
		expect(veo?.save?.seconds).toBe(8);
		expect(veo?.prompt).toMatchObject({ max: 4000, maxBytes: 4000, documented: false });
		expect(
			veo?.cells?.held.map(({ cell, state }) => [cell.resolution, cell.aspect_ratio, state]),
		).toEqual([
			["4k", "16:9", "pending"],
			["4k", "9:16", "unknown"],
		]);
	});
	test("a frame field projects one value per case-only alias, as its cells count it", () => {
		const turbo = queued.find((entry) => entry.key.model === "h3-max-turbo");
		expect(turbo?.fields.find((field) => field.wire === "resolution")?.values).toEqual([
			"480p",
			"768p",
			"1080p",
		]);
		// Offering 1080p offers its alias 1080P too, so the field stays offered in full.
		expect(
			coverage({ rows }).items.find(
				(item) =>
					item.model === "h3-max-turbo" &&
					item.operation === "text-to-video" &&
					item.option === "resolution",
			),
		).toMatchObject({ state: "contract-covered", reason: "offered in full" });
		for (const entry of queued)
			for (const field of entry.fields.filter((item) => entry.cells?.fields.includes(item.wire))) {
				const lowered = (field.values ?? []).map((value) => String(value).toLowerCase());
				expect([entry.key.model, field.wire, new Set(lowered).size]).toEqual([
					entry.key.model,
					field.wire,
					lowered.length,
				]);
			}
	});
	test("a free-text field maps to its byte limit", () => {
		expect(
			queueRowOffered({
				...queued[0],
				fields: [{ wire: "negative_prompt", kind: "free-text", maxBytes: 4000, optional: true }],
			}).negative_prompt,
		).toEqual({ maxBytes: 4000 });
	});
	test("each conditional row queues on its recorded vendor bound, and is frame-held without one", () => {
		for (const model of ["runway-gen-4.5", "wan2.6-text-to-video", "seedance-1.0-pro"]) {
			const without = queueRow(row(model), "text-to-video", { records: { bounds: [] } });
			expect([model, without]).toEqual([model, holdSentences.frame]);
			expect(queued.some((entry) => entry.key.model === model)).toBe(true);
			const key = coverage({ rows }).items.find(
				(item) => item.model === model && item.operation === "text-to-video" && !item.option,
			);
			expect(key).toMatchObject({ state: "contract-covered" });
		}
		// Seedance 1.0 Pro's 1080p frames are over the caps, so its bound holds that cell with the
		// envelope; wan2.6 sends its booleans and runway its optional seed (T8).
		const cells = (model: string) => queued.find((entry) => entry.key.model === model)?.cells;
		expect(cells("seedance-1.0-pro")).toMatchObject({
			offered: [{ resolution: "720p" }],
			held: [{ cell: { resolution: "1080p" }, state: "pending", envelope: true }],
		});
		expect(cells("wan2.6-text-to-video")?.offered).toEqual([
			{ resolution: "720p" },
			{ resolution: "1080p" },
		]);
		// Runway sizes only 16:9 and 9:16 for text; Poyo.ai's four other ratios stay held.
		expect(cells("runway-gen-4.5")?.offered).toEqual([
			{ aspect_ratio: "16:9" },
			{ aspect_ratio: "9:16" },
		]);
	});
	test("the projection is written byte for byte and stays out of client chunks", () => {
		expect(readFileSync(videoQueuePath, "utf8")).toBe(renderVideoQueue(rows));
		// The server reads its rows, never the schemas, from this projection.
		expect(readFileSync(videoQueuePath, "utf8")).not.toContain('"schemas"');
		expect(videoQueuePath.pathname).toEndWith("/src/lib/server/providers/poyo/video-queue.json");
	});
	test("the checked-in ToAPIs video composer matches the generator byte for byte", () => {
		expect(readFileSync(toapisVideoComposerPath, "utf8")).toBe(renderToapisVideoComposer());
	});
	test("the browser reads only what its composer uses, after the server's digest is taken", () => {
		const composer = readFileSync(videoComposerPath, "utf8");
		expect(composer).toBe(renderVideoComposer(rows));
		const server = JSON.parse(readFileSync(videoQueuePath, "utf8"));
		const client = JSON.parse(composer) as TabulatedVideoComposer & VideoProjection<unknown>;
		expect({ revision: client.revision, publishedAt: client.publishedAt }).toEqual({
			revision: server.revision,
			publishedAt: server.publishedAt,
		});
		// The composer rows share their repeated values (projection-tables.ts): the provider and
		// route once, each repeated property or key field once in its table, and each row as an
		// array of its columns.
		expect(Object.keys(client.tables ?? {}).sort()).toEqual([
			"frames",
			"key.model",
			"key.operation",
			"prompt",
			"references",
		]);
		expect(client.fieldTable?.columns).toEqual(expect.arrayContaining(["wire", "kind"]));
		expect(client.columns).toContain("key.model");
		const cellTable = client.cellTable;
		if (!cellTable) throw new Error("The video projection has no cell table.");
		expect(new Set(cellTable.fields).size).toBe(cellTable.fields.length);
		expect(new Set(cellTable.values).size).toBe(cellTable.values.length);
		// Encoded, no row repeats Poyo.ai's provider or route: without `shared`, a key has neither.
		expect(client.shared).toEqual({
			combinations: [],
			key: { provider: "poyo", route: "POST /api/generate/submit" },
		});
		for (const entry of expandVideoComposerRows({ ...client, shared: {} }))
			expect(Object.keys(entry.key)).toEqual(["model", "operation"]);
		const composerRows = expandVideoComposerRows(client);
		expect(composerRows).toStrictEqual(server.rows.map(composerRow));
		// `toStrictEqual` ignores property order; the expanded rows keep the file's canonical order.
		expect(JSON.stringify(composerRows)).toBe(canonicalJson(server.rows.map(composerRow)));
		for (const entry of composerRows) {
			// A frame row also carries its slots, which the composer names its frame fields by (G8).
			// An input-following frame row says so, which sets the composer's framing note.
			expect(Object.keys(entry).sort()).toEqual(
				[
					"cells",
					"combinations",
					"fields",
					"following",
					"frames",
					"key",
					"localFrames",
					"prompt",
					"references",
					"subjects",
				].filter(
					(name) =>
						(name !== "cells" || entry.cells) &&
						(name !== "frames" || entry.frames) &&
						(name !== "following" || entry.following) &&
						(name !== "localFrames" || entry.localFrames) &&
						(name !== "subjects" || entry.subjects) &&
						// A reference row carries its count, order and hint (G8b).
						(name !== "references" || "references" in entry),
				),
			);
			expect(entry.cells?.held).toBeUndefined();
			// The composer names each frame field by its role alone; the wire and index stay on the server.
			for (const slot of entry.frames ?? []) expect(Object.keys(slot)).toEqual(["role"]);
		}
		const following = (model: string, operation: string) =>
			composerRows.find((entry) => entry.key.model === model && entry.key.operation === operation)
				?.following;
		expect(following("seedance-2", "first-frame-to-video")).toBe(true);
		expect(following("seedance-2", "first-and-last-frame-to-video")).toBeUndefined();
		expect(following("gemini-omni-1.2-flash", "first-frame-to-video")).toBeUndefined();
		// HappyWan accepts public frames only.
		expect(composerRows.filter((entry) => entry.localFrames)).toEqual(
			composerRows.filter(
				(entry) => entry.frames && !["happywan", "happywan-prime"].includes(entry.key.model),
			),
		);
		// The server keeps every row whole: held cells, the Save quote and the deriver's digest.
		for (const entry of server.rows) {
			const built = queueRow(row(entry.key.model), entry.key.operation);
			expect(typeof built === "object" && built.contract).toBe(entry.contract);
			expect(entry.save.quote).toBeString();
			expect(entry.d4).toBeDefined();
		}
		expect(server.rows.some((entry: VideoQueueRow) => entry.cells?.held.length)).toBe(true);
	});
});

describe("the picker with the video composer (T7)", () => {
	const picker = pickerRows(rows);
	const reason = (model: string) => picker.find((entry) => entry.model === model)?.reason;
	for (const model of ["seedance-2.6", "seedance-2.6-flash"])
		test(`${model} keeps unqualified modes out of Queue`, () => {
			const candidate = row(model);
			expect(candidate.d4).toEqual({ d4: "closed-absent", closedBy: "both" });
			expect(projection.pending.filter((p) => p.model === model)).toEqual(
				[
					...(model.endsWith("-flash") ? ["text-to-video"] : []),
					"first-frame-to-video",
					"first-and-last-frame-to-video",
					"reference-to-video",
				].map((operation) => ({
					model,
					operation,
					reason: "output evidence awaits qualification",
				})),
			);
			if (model.endsWith("-flash")) {
				expect(projection.rows.some((r) => r.key.model === model)).toBeFalse();
				expect(reason(model)).toBe("Siluet has not verified how to save this model's result yet");
			} else
				expect(
					projection.rows.filter((r) => r.key.model === model).map((r) => r.key.operation),
				).toEqual(["text-to-video"]);
		});
	test("each projected video row queues its text-to-video, and no video row reads an image reason", () => {
		const projected = queueProjection(rows).rows;
		expect(
			picker
				.filter((entry) => entry.media === "video" && entry.queue)
				.map(({ model, queue }) => [model, queue]),
		).toEqual(
			// Each queued model lists its queued operations in its own order: its text-to-video, and
			// from G8 the frame operations each task queues (H3 Max lists only its frames).
			[...new Set(projected.map(({ key }) => key.model))]
				.filter((model) => rows.find((candidate) => candidate.model === model)?.media === "video")
				.sort()
				.map((model) => [
					model,
					(rows.find((candidate) => candidate.model === model)?.operations ?? []).filter(
						(operation) =>
							projected.some(({ key }) => key.model === model && key.operation === operation),
					),
				]),
		);
		for (const entry of picker.filter((candidate) => candidate.media === "video")) {
			expect(entry.reason).not.toContain("returns one image");
			expect(entry.reason).not.toContain("(G4)");
		}
		// G8 reads x-server-validation for their frame operations, which the frame hold names until
		// their own task queues them (R4.4, R5.2); Kling 4.0 Flash's first frame queues from T5, and
		// its reference and edit modes keep the construct.
		// G8 queues Gemini 1.2's frame operations and G8b its reference mode; its edit mode keeps the
		// construct.
		expect(reason("gemini-omni-1.2-flash")).toBe(
			"Poyo.ai's input schema uses forms Siluet does not read yet",
		);
		// T6 queues LTX's frame operations; its audio-to-video keeps the construct.
		expect(reason("ltx-2.5-fast")).toBe(
			"Poyo.ai's input schema uses forms Siluet does not read yet",
		);
		expect(reason("kling-4.0-flash")).toBe(
			"Poyo.ai's input schema uses forms Siluet does not read yet",
		);
		expect(reason("hailuo-02")).toBe(holdSentences.frame);
		expect(reason("kling-1.6/pro")).toBe(holdSentences.frame);
	});
	test("a video row without one-output evidence and without a hold reads 'returns one video'", () => {
		const injected = {
			...row("veo3.1-lite"),
			counts: undefined,
			outputPending: { "text-to-video": "no evidence of one output" },
		};
		expect(reviewOnlyReason(injected)).toBe("Poyo.ai does not document that it returns one video");
	});
});

describe("an example output Gallery cannot save holds the row", () => {
	const webm = [
		"omni-flash",
		"veo3.1-fast-official",
		"veo3.1-lite-official",
		"veo3.1-quality-official",
	];
	const sentence = "Poyo.ai's example output for this model is WebM, which Gallery cannot save yet";
	/** The file name of the example a row's bound model-page note quotes. */
	const example = (model: string) =>
		/"file_url": "([^"]+)"/.exec(
			outputNotes.find((note) => note.model === model && note.operation === "text-to-video")
				?.quote ?? "",
		)?.[1];
	test("each row reads the container from its bound example's file name", () => {
		for (const model of webm) {
			expect(example(model)).toEndWith(".webm");
			// G8 reads the same example for the frame operations.
			const examples = row(model).examples ?? {};
			expect(examples["text-to-video"]).toBe("webm");
			expect(Object.values(examples).every((container) => container === "webm")).toBe(true);
		}
		expect(row("wan3.0-text-to-video").examples).toEqual({ "text-to-video": "mp4" });
	});
	test("every queued row has MP4 evidence or a reviewed WebM exception", () => {
		// MAGI-2 and Kling 3.0's and 3.0 Turbo's Standard and Pro joined on 2026-12-10, and retired
		// Veo 3.1 Fast and Quality left the same day. The four WebM rows joined that day on their
		// example-container reviews. Hailuo 02 and Kling O3 Standard and Pro joined on host
		// documentation's frame sizes the same day.
		expect(queued).toHaveLength(50);
		const manualEvidence = new Map([
			["muse-video-2", "H.264 MP4 video file"],
			["seedance-2.6", "one 24 fps MP4 video file"],
			["pixverse-v7", "A completed task returns one MP4 video file"],
		]);
		for (const entry of queued) {
			const model = entry.key.model;
			const quote = manualEvidence.get(model);
			if (quote) {
				const url = `https://docs.poyo.ai/api-manual/video-series/${model.replaceAll(".", "-")}.md`;
				expect(pinned.pages?.[url]?.outputs[model]["text-to-video"]).toContain(quote);
				continue;
			}
			if (["happywan", "happywan-prime"].includes(entry.key.model)) {
				expect(entry.fixed?.output_format).toBe("mp4");
				expect(row(entry.key.model).counts?.["text-to-video"]).toBeNull();
				continue;
			}
			const lifted = webm.includes(entry.key.model);
			expect([
				entry.key.model,
				example(entry.key.model)?.endsWith(lifted ? ".webm" : ".mp4"),
			]).toEqual([entry.key.model, true]);
			expect(row(entry.key.model).examples?.["text-to-video"]).toBe(lifted ? "webm" : "mp4");
			expect(entry.outputNote === undefined).toBe(!lifted);
			// Review scopes Lite's container check and Wan 2.2 Fast's measured length.
			expect(entry.samePathNote !== undefined).toBe(
				["veo3.1-lite-official", "wan2.2-text-to-video-fast"].includes(entry.key.model),
			);
		}
	});
	test("an example file is not a container statement: the four WebM rows queue on their reviews (owner decisions, 2026-12-10)", () => {
		const items = coverage({ rows }).items;
		for (const model of webm) {
			expect(holds(row(model), "text-to-video")).toEqual({});
			expect(liftedExample(row(model), "text-to-video")?.models).toContain(model);
			const entry = queued.find(({ key }) => key.model === model);
			// Review binds what the documentation and checks show, and that Gallery saves only MP4.
			expect(entry?.outputNote).toStartWith(
				"Poyo.ai does not state this model's file format, and its example output is a WebM file.",
			);
			expect(entry?.outputNote).toEndWith(
				"If Poyo.ai returns another format, Gallery saves nothing, and Poyo.ai may still charge for it.",
			);
			expect(
				items.find(
					(item) => item.model === model && item.operation === "text-to-video" && !item.option,
				)?.slice,
			).not.toBe("Q · documented MP4 output");
		}
		// Their single-frame keys stay held. Google's
		// Gemini Omni statement covers text to video alone, and its Veo page covers Lite's text alone
		// (its Modalities row says "Image Not supported"), so Omni Flash's and Lite's keep their WebM
		// hold too, which the picker reads first.
		const picker = pickerRows(rows);
		const webmHeld = ["omni-flash", "veo3.1-lite-official"];
		for (const model of webm)
			expect(picker.find((entry) => entry.model === model)?.reason).toBe(
				webmHeld.includes(model) ? holdSentences.output("webm") : holdSentences.frame,
			);
		expect(holds(row("omni-flash"), "first-frame-to-video")).toEqual({
			frame: holdSentences.frame,
			output: holdSentences.output("webm"),
		});
		expect(liftedExample(row("omni-flash"), "first-frame-to-video")).toBeUndefined();
		expect(holds(row("veo3.1-lite-official"), "first-frame-to-video")).toMatchObject({
			frame: holdSentences.frame,
			output: holdSentences.output("webm"),
		});
		expect(liftedExample(row("veo3.1-lite-official"), "first-frame-to-video")).toBeUndefined();
		expect(liftedExample(row("veo3.1-fast-official"), "first-frame-to-video")?.models).toContain(
			"veo3.1-fast-official",
		);
	});
	test("the lift moves only the four rows: with MP4 examples they project the same, without the container sentence", () => {
		const mp4 = rows.map((candidate) =>
			webm.includes(candidate.model)
				? { ...candidate, examples: { "text-to-video": "mp4" } }
				: candidate,
		);
		const restored = queueProjection(mp4).rows.filter(
			(entry) => entry.key.operation === "text-to-video",
		);
		const bare = ({
			contract: _,
			outputNote: __,
			samePathNote: ___,
			...rest
		}: (typeof queued)[number]) => rest;
		expect(restored.map(bare)).toEqual(queued.map(bare));
		expect(
			restored.filter((entry) => webm.includes(entry.key.model)).map(({ key }) => key.model),
		).toEqual(webm);
	});
	test("a negative fixture: wan3.0's page showing a WebM example holds it", () => {
		const url = modelPageUrl("wan-3-0");
		const pages = pinned.pages ?? {};
		const page = pages[url];
		const model = "wan3.0-text-to-video";
		const swap = (text: string) => text.replace(".mp4", ".webm");
		const fixture = derive(model, {
			pages: {
				...pages,
				[url]: {
					...page,
					outputs: {
						...page.outputs,
						[model]: { "text-to-video": swap(page.outputs[model]["text-to-video"]) },
					},
				},
			},
			outputNotes: (pinned.outputNotes ?? []).map((note) =>
				note.model === model ? { ...note, quote: swap(note.quote) } : note,
			),
		});
		expect(fixture.counts).toEqual({ "text-to-video": null });
		expect(fixture.examples).toEqual({ "text-to-video": "webm" });
		expect(queueRow(fixture, "text-to-video")).toBe(sentence);
		expect(reviewOnlyReason(fixture)).toBe(sentence);
		const others = rows.filter((candidate) => candidate.model !== model);
		expect(
			queueProjection([fixture, ...others]).rows.some((entry) => entry.key.model === model),
		).toBe(false);
	});
});

test("a re-pin adding 1:1 to veo3.1-lite adds three held items, offers none of them and leaves its composer incomplete", () => {
	const offered = (candidate: DerivedRow[]) => {
		const projected = queueProjection(candidate).rows.filter(
			(entry) => entry.key.operation === "text-to-video",
		);
		return projected.map((entry) => ({
			key: entry.key,
			offered: queueRowOffered(entry),
			cells: entry.cells,
		}));
	};
	const fixture = rows.map((candidate) =>
		candidate.model === "veo3.1-lite"
			? {
					...candidate,
					options: candidate.options.map((option) =>
						option.field === "aspect_ratio"
							? { ...option, domain: { values: [...(option.domain.values ?? []), "1:1"] } }
							: option,
					),
				}
			: candidate,
	);
	// The composer is unchanged: the re-pin documents values it does not offer.
	const contract = offered(rows);
	const before = coverage({ rows, contract });
	const after = coverage({ rows: fixture, contract });
	const veo = (result: typeof before) =>
		result.items.filter(
			(item) => item.model === "veo3.1-lite" && item.operation === "text-to-video",
		);
	const added = veo(after).filter(
		(item) => !veo(before).some((other) => JSON.stringify(other) === JSON.stringify(item)),
	);
	expect(added.map(({ option, values, state }) => [option, values, state])).toEqual([
		["aspect_ratio × resolution", '"1:1" × "720p"', "pending"],
		["aspect_ratio × resolution", '"1:1" × "1080p"', "pending"],
		["aspect_ratio × resolution", '"1:1" × "4k"', "pending"],
	]);
	// The operation already counts as D for its 4k cell; the three cells make it C as well.
	expect(after.tagBlocking).toBe(before.tagBlocking + 1);
	expect(
		after.tag
			.filter((item) => item.key?.provider === "poyo" && item.key.model === "veo3.1-lite")
			.map(({ kind }) => kind),
	).toEqual(["C", "D"]);
});

describe("G14 §8 tests 6 and 7 on the rows G7 offers (T8)", () => {
	const entry = (model: string) => {
		const found = queued.find((candidate) => candidate.key.model === model);
		if (!found) throw new Error(`${model} does not queue.`);
		return found;
	};
	const held = (model: string) =>
		(entry(model).cells?.held ?? []).map((cell) => ({
			cell: `${cell.cell.resolution} ${cell.cell.aspect_ratio ?? ""}`.trim(),
			state: cell.state,
			envelope: cell.state === "pending" && cell.envelope === true,
			question: cell.state === "unknown" ? cell.question : undefined,
		}));
	const envelope = (model: string) =>
		held(model)
			.filter((cell) => cell.envelope)
			.map(({ cell }) => cell)
			.sort();

	test("test 6: A1 rows are offered, holding only their over-cap cells", () => {
		// Test 2's stated text cells, plus test 6's own.
		expect(envelope("ltx-2.5-fast")).toEqual(
			["1440p 16:9", "1440p 9:16", "1440p auto", "4k 16:9", "4k 9:16", "4k auto"].sort(),
		);
		expect(envelope("veo3.1-lite")).toEqual(["4k 16:9"]);
		expect(envelope("flux-3/text-to-video")).toEqual([]);
		expect(envelope("seedance-2")).toEqual([]);
		const seedance = entry("seedance-2");
		for (const aspect_ratio of ["4:3", "3:4", "21:9"])
			expect(seedance.cells?.offered).toContainEqual({ resolution: "1080p", aspect_ratio });
		expect(held("seedance-2").filter(({ state }) => state === "unknown")).toEqual([
			{ cell: "1080p auto", state: "unknown", envelope: false, question: 11 },
		]);
		// LTX text auto is offered at 720p and 1080p, read as 16:9.
		for (const resolution of ["720p", "1080p"])
			expect(
				entry("ltx-2.5-fast").cells?.offered.some(
					(cell) => cell.resolution === resolution && cell.aspect_ratio === "auto",
				),
			).toBe(true);
		// veo3.1-lite 4k 9:16 has no stated frame: unknown with question 11.
		expect(held("veo3.1-lite")).toContainEqual({
			cell: "4k 9:16",
			state: "unknown",
			envelope: false,
			question: 11,
		});
		// No other held cell on these rows is an envelope or codec cell outside test 2's and test 6's.
		expect(
			held("seedance-2")
				.filter(({ state, envelope: over }) => state === "pending" && !over)
				.map(({ cell }) => cell.split(" ")[0]),
		).toEqual(Array(7).fill("4k"));
	});

	test("test 7 behaviour: only offered cells are selectable, and a held cell never validates", () => {
		// The composer reads the projected row, as the browser does.
		const flux = entry("flux-3/text-to-video") as unknown as VideoQueueRow;
		expect(flux.cells?.offered).toContainEqual({ resolution: "1080p", aspect_ratio: "1:1" });
		expect(held("flux-3/text-to-video")).toContainEqual({
			cell: "1080p auto",
			state: "unknown",
			envelope: false,
			question: 11,
		});
		const at1080 = { ...createDerivedVideoDraft(flux).options, resolution: "1080p" };
		expect(selectableValue(flux, at1080, "aspect_ratio", "1:1")).toBe(true);
		expect(selectableValue(flux, at1080, "aspect_ratio", "auto")).toBe(false);
		const refused = validateDerivedVideoDraft(flux, {
			...createDerivedVideoDraft(flux, "A kite over dunes"),
			options: { ...at1080, aspect_ratio: "auto" },
		});
		expect(refused.ok).toBe(false);
		expect(held("veo3.1-lite")).toEqual([
			{ cell: "4k 16:9", state: "pending", envelope: true, question: undefined },
			{ cell: "4k 9:16", state: "unknown", envelope: false, question: 11 },
		]);
	});

	test("seedance-1.0-pro text 1080p is held over the caps once its bound makes it offered", () => {
		const bound = {
			sources: [{ url: "https://example.test/bound", accessedAt: "2026-11-29", quote: "bound" }],
		};
		const offered = queueRow(row("seedance-1.0-pro"), "text-to-video", {
			records: {
				bounds: [
					{ model: "seedance-1.0-pro", tier: "720p", edge: 1504, area: 962_560, ...bound },
					{ model: "seedance-1.0-pro", tier: "1080p", edge: 2176, area: 2_088_960, ...bound },
				],
			},
		});
		if (typeof offered === "string") throw new Error(offered);
		expect(offered.cells?.held).toMatchObject([
			{ cell: { resolution: "1080p" }, state: "pending", envelope: true },
		]);
	});

	test("a row with no frame field whose only cell is over the caps never queues", () => {
		// kling-3.0/4K's text key sends no frame field: its one empty cell takes the 4K bound. With
		// one output recorded, nothing else refuses it, so Gallery could not save what it charges for.
		const kling = row("kling-3.0/4K");
		const { "text-to-video": _, ...outputPending } = kling.outputPending ?? {};
		const stub: DerivedRow = {
			...kling,
			outputPending,
			counts: { ...kling.counts, "text-to-video": null },
		};
		const bounds = [
			{
				model: "kling-3.0/4K",
				tier: "4k",
				edge: 3840,
				area: 3840 * 2160,
				sources: [{ url: "https://example.test/bound", accessedAt: "2026-12-08", quote: "bound" }],
			},
		];
		expect(queueRow(stub, "text-to-video", { records: { bounds } })).toBe("no offered cell");
	});
});

test("the LTX rows queue their text-to-video once booleans qualify, named by their frame operations", () => {
	const picker = pickerRows(rows);
	for (const model of ["ltx-2.5-fast", "ltx-2.5-pro"]) {
		const listed = picker.find((entry) => entry.model === model);
		// G8 T6 queues their frame operations; audio-to-video keeps x-server-validation.
		expect(listed?.queue).toEqual([
			"text-to-video",
			"first-frame-to-video",
			"first-and-last-frame-to-video",
		]);
		expect(listed?.reason).toBe("Poyo.ai's input schema uses forms Siluet does not read yet");
	}
});

test("wan2.5 is verified for free text: offered alone, its silent fields keep their questions", () => {
	const entry = verifiedOptions(rows).find(({ key }) => key.model === "wan2.5-text-to-video");
	expect(entry).toBeDefined();
	// Its frames are explicit W*H values, a rectangular key, so the entry needs no cells (R1.14).
	expect(entry && "cells" in entry).toBe(false);
	expect(entry?.offered.negative_prompt).toEqual({ maxBytes: 4000 });
	const items = coverage({ rows }).items.filter(
		(item) => item.model === "wan2.5-text-to-video" && item.operation === "text-to-video",
	);
	expect(items.find((item) => !item.option)).toMatchObject({ state: "verified" });
	expect(items.find((item) => item.option === "negative_prompt")).toMatchObject({
		state: "unknown",
		question: 10,
	});
	for (const option of ["audio", "seed"])
		expect(items.find((item) => item.option === option)).toMatchObject({
			state: "unknown",
			question: 11,
		});
	expect(pickerRows(rows).find((entry) => entry.model === "wan2.5-text-to-video")?.queue).toEqual([
		"text-to-video",
	]);
});

describe("price bindings", () => {
	const boundKinds = [
		"per-request-table",
		"per-second-table",
		"per-second-frame-table",
		"per-second",
	];
	const alwaysSent = (entry: (typeof queued)[number], wire: string) =>
		Object.hasOwn(entry.fixed ?? {}, wire) ||
		entry.fields.some((field) => field.wire === wire && !field.optional);

	test("each row binds and sends its form’s dimensions and requested seconds", () => {
		expect(queued.length).toBeGreaterThan(0);
		for (const entry of queued) {
			const form = priceFormFor(entry.key.model, entry.key.operation);
			if (!form || !boundKinds.includes(form.kind)) {
				expect([entry.key.model, entry.price]).toEqual([entry.key.model, undefined]);
				continue;
			}
			const dims = formDims(form);
			expect([entry.key.model, entry.price]).toEqual([
				entry.key.model,
				{ dims, ...(form.seconds && { seconds: form.seconds }) },
			]);
			const wires = dims.map((dim) => (typeof dim === "string" ? dim : dim.tier));
			for (const wire of [...wires, ...(form.seconds ? [form.seconds] : [])])
				expect([entry.key.model, wire, alwaysSent(entry, wire)]).toEqual([
					entry.key.model,
					wire,
					true,
				]);
		}
	});

	test("a level the request may leave out leaves the row unbound, with its reason", () => {
		const form = priceFormFor("seedance-2", "text-to-video") as PriceForm;
		const fields = [
			{ wire: "resolution", kind: "enum", values: ["480p"], optional: true },
		] as const;
		const key = queued[0].key;
		expect(priceBinding(form, { key, fields })).toBe(
			"Its price reads resolution, which the request may leave out.",
		);
		expect(priceBinding(form, { key, fields: [{ ...fields[0], optional: undefined }] })).toBe(
			"Its price reads duration, which the request may leave out.",
		);
		expect(
			priceBinding(form, { key, fields: [], fixed: { resolution: "480p", duration: 5 } }),
		).toEqual({
			dims: ["resolution"],
			seconds: "duration",
		});
	});
});

test("a video row's output_format picks a container, so Queue never reads it as Gallery's image types", () => {
	const happywan = rows.find(({ model }) => model === "happywan");
	const container = happywan?.options.find(({ field }) => field === "output_format");
	if (!happywan || !container) throw new Error("Expected HappyWan's output_format.");
	expect(container.domain.values).toEqual(["mp4", "mov"]);
	expect(queueField(happywan, container, "text-to-video")).toMatchObject({
		wire: "output_format",
		values: ["mp4", "mov"],
		preselect: "mp4",
	});
});

test("MAGI-2's text-to-video never sends auto, which its schema reserves for image_urls mode", () => {
	// "Text-to-video and reference-to-video use `16:9` (default), `9:16`, `1:1`, `4:3`, `3:4` or
	// `21:9`. With `image_urls`, the video follows the aspect ratio of the first frame; leave this
	// field empty or send `auto`."
	const magi = queued.find((entry) => entry.key.model === "magi-2");
	expect(magi?.fields.find(({ wire }) => wire === "aspect_ratio")?.values).not.toContain("auto");
	expect(
		[...(magi?.cells?.offered ?? []), ...(magi?.cells?.held ?? []).map(({ cell }) => cell)].some(
			(cell) => cell.aspect_ratio === "auto",
		),
	).toBe(false);
});

test("MAGI-2 holds its stated 2182 × 950 widescreen frame and offers the other fixed ratios", () => {
	const magi = queued.find((entry) => entry.key.model === "magi-2");
	expect(magi?.cells?.offered.map(({ aspect_ratio }) => aspect_ratio)).toEqual([
		"16:9",
		"9:16",
		"1:1",
		"4:3",
		"3:4",
	]);
	const held = Object.fromEntries(
		(magi?.cells?.held ?? []).map(({ cell, ...rest }) => [String(cell.aspect_ratio), rest]),
	);
	expect(held["21:9"]).toEqual({
		state: "pending",
		envelope: true,
		reason: "1080p × 21:9: over Gallery's video frame limits",
	});
});

test("video cell compaction rejects combinations that cannot round-trip", () => {
	expect(() => compactVideoCells([{ fields: [], offered: [{}] }])).toThrow("named fields");
	expect(() => compactVideoCells([{ fields: ["resolution"], offered: [{}] }])).toThrow(
		"resolution",
	);
});

test("Kling 4.0 admits four single-prompt SDR generation modes only", () => {
	const kling = projection.rows.filter(({ key }) => key.model === "kling-4.0") as VideoQueueRow[];
	expect(kling.map(({ key }) => key.operation).sort()).toEqual([
		"first-and-last-frame-to-video",
		"first-frame-to-video",
		"reference-to-video",
		"text-to-video",
	]);
	for (const item of kling) {
		const frames = item.key.operation.startsWith("first-");
		expect(item).toMatchObject({
			d4: { d4: "closed-absent", closedBy: "both" },
			prompt: { min: 1, max: 26000, maxBytes: 104000 },
			save: { seconds: 30 },
		});
		const start = Object.fromEntries(item.fields.map(({ wire, preselect }) => [wire, preselect]));
		expect({ ...item.fixed, ...start }).toEqual({
			...(frames ? {} : { aspect_ratio: "16:9" }),
			dynamic_range: "sdr",
			duration: 5,
			resolution: frames ? "720p" : "1080p",
		});
		const references = item.key.operation === "reference-to-video";
		if (references)
			expect(item.references).toMatchObject({ wire: "reference_image_urls", min: 1, max: 10 });
		else expect(item.references).toBeUndefined();
		const ratios = ["16:9", "9:16", "1:1", ...(references ? [] : ["auto"])];
		const expected = frames
			? ["720p"]
			: ["720p 21:9", ...ratios.flatMap((ratio) => [`720p ${ratio}`, `1080p ${ratio}`])];
		expect(
			item.cells?.offered
				.map((cell) => [cell.resolution, cell.aspect_ratio].filter(Boolean).join(" "))
				.sort(),
		).toEqual(expected.sort());
		expect(item.cells?.offered.every((cell) => cell.dynamic_range === "sdr")).toBe(true);
		expect(item.cells?.held.some(({ cell }) => cell.dynamic_range === "hdr")).toBe(true);
		expect(item.cells?.held.some(({ cell }) => cell.resolution === "4k")).toBe(true);
		const links = ["https://images.example.com/one.png", "https://images.example.com/two.png"];
		const slots = links.slice(0, item.frames?.length ?? 1);
		const draft = createDerivedVideoDraft(item, "Dawn", slots, slots);
		const mixed = { startImage: links[1], subjects: [links] };
		expect(validateDerivedVideoDraft(item, { ...draft, ...mixed }).ok).toBe(references);
		for (const cell of item.cells?.offered ?? []) {
			const { dynamic_range, ...selection } = cell;
			if (references) {
				const active = validateDerivedVideoDraft(item, {
					...draft,
					...mixed,
					options: { duration: 3, ...selection },
				});
				if (!active.ok) throw new Error(JSON.stringify(active));
				expect(buildDerivedVideoBody(item, active.draft).input).toEqual({
					prompt: "Dawn",
					duration: 3,
					...selection,
					dynamic_range: "sdr",
					image_urls: [links[1]],
					reference_image_urls: slots,
					kling_elements: [{ element_input_urls: links }],
				});
			}
			const checked = validateDerivedVideoDraft(item, {
				...draft,
				options: { duration: 5, ...selection },
			});
			if (!checked.ok) throw new Error(JSON.stringify(checked));
			expect(buildDerivedVideoBody(item, checked.draft)).toEqual({
				model: "kling-4.0",
				input: {
					prompt: "Dawn",
					duration: 5,
					...selection,
					dynamic_range: "sdr",
					...(frames && { image_urls: slots }),
					...(references && { reference_image_urls: slots }),
				},
			});
		}
		for (const cell of [
			...(item.cells?.held.map(({ cell }) => cell) ?? []),
			{ resolution: "1440p" },
			{ aspect_ratio: "2:1" },
			{ dynamic_range: "dolby" },
		]) {
			const options: Record<string, unknown> = { ...draft.options, ...cell };
			if (options.dynamic_range === "sdr") delete options.dynamic_range;
			expect(validateDerivedVideoDraft(item, { ...draft, options }).ok).toBe(false);
			if (references)
				expect(validateDerivedVideoDraft(item, { ...draft, ...mixed, options }).ok).toBe(false);
		}
	}
});

test("Kling 4.0 holds only the affected modes when a starting rule or an OpenAPI binding disappears", () => {
	const model = "kling-4.0";
	const { input, spec } = pinned.models[model];
	const schema = structuredClone(pinned.schemas[input]);
	const { duration } = schema.properties as { duration: { maximum: number } };
	duration.maximum = 31;
	const without = (id: string) => ({ rules: pinned.rules.filter((rule) => rule.id !== id) });
	for (const changes of [
		{ manifest: { ...pinned.manifest, [spec]: "changed" } },
		{ schemas: { ...pinned.schemas, [input]: schema } },
		without("kling-4.0-duration"),
	]) {
		const altered = derive(model, changes);
		for (const mode of [
			"text-to-video",
			"reference-to-video",
			"first-frame-to-video",
			"first-and-last-frame-to-video",
		] as const)
			expect(typeof queueRow(altered, mode)).toBe("string");
	}
	for (const mode of [
		"text-to-video",
		"reference-to-video",
		"first-frame-to-video",
		"first-and-last-frame-to-video",
	] as const)
		expect(typeof queueRow({ ...row(model), basis: "changed" }, mode)).toBe("string");
	for (const source of ["catalog", "rest"]) {
		const missing = derive(model, without(`kling-4.0-image-subjects-${source}`));
		expect(typeof queueRow(missing, "reference-to-video")).toBe("string");
		expect(typeof queueRow(missing, "first-frame-to-video")).toBe("object");
		expect(typeof queueRow(missing, "text-to-video")).toBe("object");
	}
	const text = derive(model, without("kling-4.0-text-ratio"));
	expect(typeof queueRow(text, "text-to-video")).toBe("string");
	expect(typeof queueRow(text, "first-frame-to-video")).toBe("object");
	expect(typeof queueRow(text, "reference-to-video")).toBe("object");
});

test("Hailuo 2.3 needs the OpenAPI tier limits and model page, independently of pricing", () => {
	const model = "hailuo-2.3";
	const { spec, input } = pinned.models[model];
	const op = "text-to-video";
	expect(queueRow(row(model), op)).toMatchObject({
		save: { seconds: 10 },
		price: { dims: ["resolution", "duration"] },
		combinations: [{ when: { duration: 10 }, refuses: { resolution: ["1080p"] } }],
	});
	const start = "first-frame-to-video";
	const frame = queueRow(row(model), start);
	expect(frame).toMatchObject({
		following: true,
		localFrames: true,
		save: { seconds: 10 },
		rateKey: "hailuo-2.3:first-frame-to-video",
		combinations: [{ when: { duration: 10 }, refuses: { resolution: ["1080p"] } }],
		price: { dims: ["resolution", "duration"] },
		frames: [{ wire: "start_image_url", role: "start" }],
	});
	const withoutHost = guidePages.filter(
		(page) => page.url !== "https://docs.leonardo.ai/v1.0/docs/hailuo-23.md",
	);
	expect(typeof queueRow(row(model), start, { pages: withoutHost })).toBe("string");
	expect(typeof queueRow(row(model), op, { pages: withoutHost })).toBe("object");
	const pages = { ...pinned.pages };
	delete pages["https://poyo.ai/models/hailuo-2-3/llms.txt"];
	for (const change of [
		{ pages },
		{ manifest: { ...pinned.manifest, [spec]: "changed" } },
		{ descriptions: { ...pinned.descriptions, [spec]: "changed" } },
		{
			schemas: {
				...pinned.schemas,
				[input]: { ...pinned.schemas[input], additionalProperties: false },
			},
		},
	])
		for (const mode of [op, start] as const)
			expect(typeof queueRow(derive(model, change), mode)).toBe("string");
});

test.each([
	["kling-3.0/standard", "kling-3.0/pro", "first-and-last-frame-to-video"],
	["kling-o3/standard", "kling-o3/pro", "first-and-last-frame-to-video"],
	["kling-o3/standard", "kling-o3/pro", "first-frame-to-video"],
] as const)("%s offers its fixed tier while %s stays held for %s", (model, pro, op) => {
	const frame = queueRow(row(model), op);
	expect(frame).toMatchObject({
		following: true,
		localFrames: true,
		fixed: { multi_shots: false },
		save: { seconds: 15 },
		price: { dims: ["sound"], seconds: "duration" },
	});
	expect(frame).not.toHaveProperty("cells");
	expect(typeof queueRow(row(pro), op)).toBe("string");
	const pages = { ...pinned.pages };
	if (model === "kling-o3/standard") {
		const source = "https://docs.dev.runwayml.com/api.md";
		delete pages[source];
		expect(typeof queueRow({ ...row(model), basis: "changed" }, op)).toBe("string");
		expect(
			typeof queueRow(row(model), op, {
				pages: guidePages.map((page) => (page.url === source ? { ...page, following: {} } : page)),
			}),
		).toBe("string");
	} else {
		delete pages["https://poyo.ai/models/kling-3-api/llms.txt"];
		expect(typeof queueRow(row(model), "first-frame-to-video")).toBe("string");
	}
	expect(typeof queueRow(derive(model, { pages }), op)).toBe("string");
	const spec = pinned.models[model].spec;
	expect(
		typeof queueRow(derive(model, { manifest: { ...pinned.manifest, [spec]: "changed" } }), op),
	).toBe("string");
	if (op === "first-and-last-frame-to-video")
		expect(typeof queueRow(row(model), op, { records: { following: [] } })).toBe("string");
});

test.each([
	["kling-3.0-turbo", "kling-3-0-turbo", 15, { dims: [], seconds: "duration" }],
	["kling-2.1", "kling-2-1", 10, { dims: ["duration"] }],
] as const)(
	"%s Standard queues one starting frame with its reviewed guides",
	(id, slug, seconds, price) => {
		const model = `${id}/standard`,
			op = "first-frame-to-video";
		const source = row(model);
		const start = queueRow(source, op);
		expect(start).toMatchObject({
			following: true,
			localFrames: true,
			save: { seconds },
			price,
		});
		expect(start).not.toHaveProperty("cells");
		expect(typeof queueRow(row(`${id}/pro`), op)).toBe("string");
		for (const url of [
			`https://poyo.ai/models/${slug}/llms.txt`,
			`https://docs.poyo.ai/api-manual/video-series/${slug}.md`,
			...(id === "kling-3.0-turbo"
				? ["https://docs.toapis.com/docs/en/api-reference/videos/kling-3.0-turbo/generation.md"]
				: []),
		]) {
			const pages = { ...pinned.pages };
			pages[url] = { ...pages[url], sha256: "changed" };
			expect(typeof queueRow(derive(model, { pages }), op)).toBe("string");
			expect(
				typeof queueRow(source, op, { pages: guidePages.filter((page) => page.url !== url) }),
			).toBe("string");
		}
		const { spec } = pinned.models[model];
		expect(
			typeof queueRow(derive(model, { manifest: { ...pinned.manifest, [spec]: "changed" } }), op),
		).toBe("string");
	},
);

test("Kling 2.1 Standard requires one scalar start, its price basis and both Kie.ai sections", () => {
	const source = row("kling-2.1/standard"),
		op = "first-frame-to-video";
	expect(queueRow(source, op)).toMatchObject({
		frames: [{ role: "start", wire: "start_image_url" }],
	});
	expect(typeof queueRow({ ...source, basis: "changed" }, op)).toBe("string");
	const slot = source.frames?.[op]?.[0];
	if (!slot) throw new Error("Missing scalar start");
	for (const replacement of [
		{ ...slot, index: 0 },
		{ ...slot, wire: "image_urls" },
		{ ...slot, role: "end" },
	] as const)
		expect(typeof queueRow({ ...source, frames: { [op]: [replacement] } }, op)).toBe("string");
	expect(kling21Host.sections).toHaveLength(2);
	for (const section of kling21Host.sections) {
		const pages = guidePages.map((page) =>
			page.url === kling21Host.url ? { ...page, sections: [section] } : page,
		);
		expect(queueRow(source, op, { pages })).toBe("video guide needs review");
	}
});

test("Kling O3 Standard needs each Runway guide section only for a lone start", () => {
	const source = row("kling-o3/standard");
	const op = "first-frame-to-video";
	expect(queueRow(source, op)).toMatchObject({
		frames: [{ role: "start", wire: "image_urls", index: 0 }],
		rateKey: "kling-o3/standard:first-frame-to-video",
	});
	const pair = source.frames?.["first-and-last-frame-to-video"];
	if (!pair) throw new Error("Missing paired-frame slots");
	expect(typeof queueRow({ ...source, frames: { [op]: pair } }, op)).toBe("string");
	const { url, sections } = klingO3Guide;
	expect(sections).toHaveLength(3);
	const paired = queueRow(source, "first-and-last-frame-to-video");
	const text = queueRow(source, "text-to-video");
	for (const [index, section] of sections.entries()) {
		const change = index === 1 ? { quotes: [] } : { sha256: "changed" };
		const pages = guidePages.map((page) =>
			page.url === url
				? {
						...page,
						sections: sections.map((item) => (item === section ? { ...item, ...change } : item)),
					}
				: page,
		);
		expect(queueRow(source, op, { pages })).toBe("video guide needs review");
		expect(queueRow(source, "first-and-last-frame-to-video", { pages })).toEqual(paired);
		expect(queueRow(source, "text-to-video", { pages })).toEqual(text);
	}
});
