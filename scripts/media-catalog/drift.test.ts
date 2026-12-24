import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { frameBounds } from "../../src/lib/server/providers/poyo/catalog/frames/bounds";
import { explicitRatios } from "../../src/lib/server/providers/poyo/catalog/frames/explicit-ratios";
import { inputFollowing } from "../../src/lib/server/providers/poyo/catalog/frames/input-following";
import { translator } from "../../src/lib/server/providers/poyo/catalog/image/translator";
import { ideogramMaskEvidence } from "../../src/lib/server/providers/poyo/catalog/references";
import { vertexVeo31 } from "../../src/lib/server/providers/poyo/example-containers";
import { measuredFlashEvidence } from "../../src/lib/server/providers/toapis/flash-edit";
import {
	type KlingOperationEvidence,
	klingOperationEvidence,
} from "../../src/lib/server/providers/toapis/kling-operation-evidence";
import { nanoEvidence } from "../../src/lib/server/providers/toapis/nano-evidence";
import { klingFrameCandidates } from "../../src/lib/server/providers/toapis/video/kling-frames";
import { h3FrameCandidates } from "../../src/lib/server/providers/toapis/video/minimax-h3";
import { seedance2FrameCandidates } from "../../src/lib/server/providers/toapis/video/seedance-2-frames";
import { seedancePairGuides } from "../../src/lib/server/providers/toapis/video/seedance-2-pair";
import { seedance2TextCandidates } from "../../src/lib/server/providers/toapis/video/seedance-2-text";
import { viduFrameCandidates } from "../../src/lib/server/providers/toapis/video/vidu-frames";
import { toapisPages } from "../../src/lib/shared/media-catalog/toapis/descriptors";
import { failingModelPages, imageModelPage, modelPage } from "../../tests/fixtures/poyo-model-page";
import {
	type Baseline,
	changedPaths,
	committedBaseline,
	drift,
	evidenceSourcePages,
	fetchMirror,
	frameSourcePages,
	headRevision,
	mirrorPath,
	parseArgs,
	quoteProblems,
	readMirror,
	redirectText,
	renderReport,
	repinCheck,
	untrusted,
	type WatchedPage,
} from "./drift";
import { projectCatalog, projectOpenApi, sha256 } from "./project";
import record from "./sources/sources.json";
import { videoMarkdownPublications } from "./video-markdown-publications";

// Fresh fixtures: a three-entry catalog, a docs index with two specs, two reviewed REST pages,
// one ToAPIs descriptor page, the ToAPIs model list, public catalog and docs index.
const entry = (model_id: string, category: string, extra: object = {}) => ({
	model_id,
	category,
	status: "stable",
	service_type: "generate",
	execution_mode: "async",
	input_schema: {
		type: "object",
		properties: { prompt: { type: "string" }, size: { type: "string", enum: ["1:1", "16:9"] } },
	},
	billing: { type: "fixed", credits: 4 },
	...extra,
});
const items = [
	entry("fixture-image", "text2img"),
	entry("fixture-video", "video"),
	entry("fixture-edit", "img2img"),
	entry("fixture-chat", "chat"),
];
const catalogText = (list: object[]) => JSON.stringify({ has_more: false, items: list });
const index = (paths: string[]) =>
	`# Fixture\n\n## OpenAPI Specs\n\n${paths.map((path) => `- [spec](${path})`).join("\n")}\n\n## Other\n`;
const spec = (models: string[], properties: object) =>
	JSON.stringify({
		components: {
			schemas: {
				SubmitRequest: {
					type: "object",
					properties: {
						model: { type: "string", enum: models },
						input: { type: "object", properties },
					},
				},
			},
		},
	});
const pinned = "f".repeat(40);
const head = "e".repeat(40);
const pages = {
	rest: "https://docs.poyo.ai/api-manual/image-series/fixture-image.md",
	descriptor: "https://docs.toapis.com/docs/en/api-reference/images/fixture/generation.md",
	list: "https://docs.toapis.com/docs/en/api-reference/chat/list-models.md",
	catalog: "https://docs.toapis.com/docs/en/api-reference/models.md",
	index: "https://docs.toapis.com/docs/en.md",
};
type Files = Record<string, string>;
const upstreamFiles = (): Files => ({
	revision: `${pinned}\n`,
	"capability-catalog.json": catalogText(items),
	"llms.txt": index(["/api-manual/one.json", "/api-manual/two.json"]),
	"openapi/api-manual/one.json": spec(["fixture-image", "fixture-edit"], {
		prompt: { type: "string" },
	}),
	"openapi/api-manual/two.json": spec(["fixture-video"], { prompt: { type: "string" } }),
	[mirrorPath(pages.rest)]: "# Fixture image\n\nNo prompt limit is stated.\n",
	[mirrorPath(pages.descriptor)]:
		"# Fixture ToAPIs image\n\nUse the [status endpoint](/docs/en/api-reference/tasks/image-status).\n",
	[mirrorPath(pages.list)]: "# List Models\n",
	[mirrorPath(pages.catalog)]: "# Public Model Catalog\n\n- fixture\n",
	[mirrorPath(pages.index)]: "# ToAPIs\n",
});

/** A baseline pinned to the fixture upstream as it stands, the way a re-pin records it. */
function fixtureBaseline(files = upstreamFiles()): Baseline {
	const fixtureRecord = {
		...record,
		catalog: {
			...record.catalog,
			revision: pinned,
			upstream: record.catalog.upstream.replace(record.catalog.revision, pinned),
			upstreamSha256: sha256(files["capability-catalog.json"]),
		},
		openapi: {
			...record.openapi,
			date: "2026-01-01",
			extraIds: { ...record.openapi.extraIds, ids: [] },
			noModelSpecs: { ...record.openapi.noModelSpecs, paths: [] },
		},
	};
	const catalog = projectCatalog(files["capability-catalog.json"], pinned);
	const openapi = projectOpenApi(
		files["llms.txt"],
		(path) => files[`openapi${path}`],
		new Set(["fixture-image", "fixture-video", "fixture-edit"]),
		"2026-01-01",
		new Set(),
	);
	const watched: WatchedPage[] = [
		{ kind: "rest", url: pages.rest, sha256: sha256(files[mirrorPath(pages.rest)]), note: "q10" },
		{
			kind: "toapis-descriptor",
			url: pages.descriptor,
			sha256: sha256(files[mirrorPath(pages.descriptor)]),
			note: "fixture descriptor",
			status: { names: [], links: [3] },
		},
		{
			kind: "toapis-model-list",
			url: pages.list,
			sha256: sha256(files[mirrorPath(pages.list)]),
			note: "model list",
		},
		{
			kind: "toapis-catalog",
			url: pages.catalog,
			sha256: sha256(files[mirrorPath(pages.catalog)]),
			note: "public catalog",
		},
		{
			kind: "toapis-index",
			url: pages.index,
			sha256: sha256(files[mirrorPath(pages.index)]),
			note: "docs index",
		},
	];
	return { record: fixtureRecord, catalog, openapi, pages: watched };
}
const reader = (files: Files) => (path: string) => files[path];

test("an unchanged upstream passes", () => {
	const files = upstreamFiles();
	const result = drift(fixtureBaseline(files), reader(files));
	expect(result.findings).toEqual([]);
	expect(renderReport(result)).toContain("No drift");
});

test("a reviewed Markdown publication accepts only its exact bytes or the original pin", () => {
	const files = upstreamFiles();
	const baseline = fixtureBaseline(files);
	const page = baseline.pages.find(({ url }) => url === pages.rest);
	if (!page) throw new Error("Missing REST fixture.");
	const path = mirrorPath(page.url);
	const frontMatter = "---\nagent:\n  method: GET\n---\n\n";
	const published = frontMatter + files[path];
	page.publishedSha256 = sha256(published);
	const findings = (markdown: string) =>
		drift(baseline, reader({ ...files, [path]: markdown })).findings;

	expect(findings(files[path])).toEqual([]);
	expect(findings(published)).toEqual([]);
	for (const changed of [`${published}\nNew field: duration.\n`, published.replace("GET", "POST")])
		expect(findings(changed)).toEqual([
			expect.objectContaining({ subject: page.url, change: "changed" }),
		]);
});

test("a moved head with an unchanged catalog file passes and names the head", () => {
	const files = upstreamFiles();
	const baseline = fixtureBaseline(files);
	const result = drift(baseline, reader({ ...files, revision: `${head}\n` }));
	expect(result.findings).toEqual([]);
	expect(result.head).toBe(head);
	expect(renderReport(result)).toContain(head);
});

test("a catalog with one model added, one removed, one enum changed and one billing changed fails and lists all four", () => {
	const baseline = fixtureBaseline();
	const changed = [
		entry("fixture-image", "text2img", {
			input_schema: {
				type: "object",
				properties: {
					prompt: { type: "string" },
					size: { type: "string", enum: ["1:1", "16:9", "9:16"] },
				},
			},
		}),
		// fixture-video removed.
		entry("fixture-edit", "img2img", { billing: { type: "fixed", credits: 5 } }),
		entry("fixture-new", "text2vid"),
		entry("fixture-chat", "chat"),
	];
	const files = {
		...upstreamFiles(),
		revision: head,
		"capability-catalog.json": catalogText(changed),
	};
	const result = drift(baseline, reader(files));
	const catalog = result.findings.filter((finding) => finding.source === "Poyo.ai catalog");
	expect(catalog.map(({ change, subject }) => `${change} ${subject}`)).toEqual([
		`changed ${head}`,
		"added fixture-new",
		"removed fixture-video",
		"changed fixture-edit",
		"changed fixture-image",
	]);
	expect(catalog.find((f) => f.subject === "fixture-image")?.detail).toBe(
		"input_schema.properties.size.enum",
	);
	expect(catalog.find((f) => f.subject === "fixture-edit")?.detail).toBe("billing.credits");
	expect(catalog.find((f) => f.subject === "fixture-new")?.detail).toBe("text2vid");
	const report = renderReport(result);
	for (const subject of ["fixture-new", "fixture-video", "fixture-edit", "fixture-image"])
		expect(report).toContain(subject);
});

/** The upstream with a changed head catalog, and the pinned catalog fetched beside it. */
const movedCatalog = (list: object[], pinnedText = catalogText(items)) => ({
	...upstreamFiles(),
	"capability-catalog.json": catalogText(list),
	"pinned-capability-catalog.json": pinnedText,
});

test("out-of-scope entries changed in categories seen at the pin pass, listed as notices", () => {
	const files = movedCatalog([
		...items.slice(0, 3),
		entry("fixture-chat", "chat", { billing: { type: "fixed", credits: 9 } }),
		entry("fixture-chat-2", "chat"),
	]);
	const result = drift(fixtureBaseline(), reader(files));
	expect(result.findings).toEqual([]);
	expect(
		result.notices?.map(({ change, subject, detail }) => `${change} ${subject} ${detail}`),
	).toEqual([
		expect.stringMatching(/^changed .* the in-scope projection is unchanged/),
		"added fixture-chat-2 chat",
		"changed fixture-chat chat",
	]);
	const report = renderReport(result);
	expect(report).toContain("**No drift.**");
	expect(report).toContain("### Notices");
	expect(report).toContain("- Poyo.ai catalog added: `fixture-chat-2` (`chat`)");
});

test("an entry in a category not seen at the pin, or an in-scope entry that moved, fails", () => {
	for (const [list, subject, detail] of [
		[
			[...items, entry("fixture-song", "music")],
			"fixture-song",
			"music, a category not seen at the pin",
		],
		[
			[...items.slice(0, 3), entry("fixture-chat", "audio")],
			"fixture-chat",
			"audio, a category not seen at the pin",
		],
		[
			[...items.slice(1), entry("fixture-image", "text2img", { description: "new" })],
			"fixture-image",
			"text2img, an in-scope category",
		],
	] as const) {
		const result = drift(fixtureBaseline(), reader(movedCatalog([...list])));
		expect(result.findings.map((finding) => finding.subject)).toEqual([
			expect.any(String),
			subject,
		]);
		expect(result.findings[1].detail).toBe(detail);
		expect(renderReport(result)).toContain("**Drift: 2 findings.**");
	}
});

test("an out-of-scope change fails while the pinned catalog is missing or does not match its digest", () => {
	const list = [...items, entry("fixture-chat-2", "chat")];
	for (const files of [
		{ ...upstreamFiles(), "capability-catalog.json": catalogText(list) },
		movedCatalog(list, `${catalogText(items)} `),
	]) {
		const result = drift(fixtureBaseline(), reader(files));
		expect(result.findings).toHaveLength(1);
		expect(result.findings[0]).toMatchObject({ source: "Poyo.ai catalog", change: "changed" });
		expect(result.findings[0].detail).toContain("the pinned catalog could not be verified");
	}
});

test("a catalog that no longer projects fails with the reason", () => {
	const files = { ...upstreamFiles(), "capability-catalog.json": catalogText([{ model_id: 1 }]) };
	const result = drift(fixtureBaseline(), reader(files));
	expect(result.findings.at(-1)).toMatchObject({ change: "unprojectable" });
	expect(result.findings.at(-1)?.detail).toContain("malformed catalog entry");
});

test("a changed OpenAPI spec fails and names the inputs it changes", () => {
	const files = {
		...upstreamFiles(),
		"openapi/api-manual/one.json": spec(["fixture-image", "fixture-edit"], {
			prompt: { type: "string", maxLength: 100 },
		}),
	};
	const result = drift(fixtureBaseline(), reader(files));
	expect(
		result.findings.map(({ source, change, subject }) => `${source}|${change}|${subject}`),
	).toEqual([
		"OpenAPI spec|changed|/api-manual/one.json",
		"OpenAPI input|changed|fixture-edit",
		"OpenAPI input|changed|fixture-image",
	]);
});

test("a changed docs index fails and lists the specs it adds and removes", () => {
	const files = {
		...upstreamFiles(),
		"llms.txt": index(["/api-manual/one.json", "/api-manual/three.json"]),
		"openapi/api-manual/three.json": spec(["fixture-video"], { prompt: { type: "string" } }),
	};
	const result = drift(fixtureBaseline(), reader(files));
	const lines = result.findings.map(
		({ source, change, subject }) => `${source}|${change}|${subject}`,
	);
	expect(lines).toEqual([
		"Poyo.ai docs index|changed|https://docs.poyo.ai/llms.txt",
		"OpenAPI spec|added|/api-manual/three.json",
		"OpenAPI spec|removed|/api-manual/two.json",
		"OpenAPI input|changed|fixture-video",
	]);
	expect(result.findings[3].detail).toBe("spec /api-manual/two.json → /api-manual/three.json");
});

test("a changed REST page, ToAPIs descriptor page, model list, public catalog or docs index fails the same way", () => {
	for (const [kind, url] of [
		["rest", pages.rest],
		["toapis-descriptor", pages.descriptor],
		["toapis-model-list", pages.list],
		["toapis-catalog", pages.catalog],
		["toapis-index", pages.index],
	] as const) {
		const files = upstreamFiles();
		const baseline = fixtureBaseline(files);
		files[mirrorPath(url)] += "One more line.\n";
		const result = drift(baseline, reader(files));
		expect(result.findings).toHaveLength(1);
		expect(result.findings[0]).toMatchObject({ change: "changed", subject: url });
		expect(result.findings[0].source).toBe(
			{
				rest: "Poyo.ai REST page",
				"toapis-descriptor": "ToAPIs descriptor page",
				"toapis-model-list": "ToAPIs model list",
				"toapis-catalog": "ToAPIs public catalog",
				"toapis-index": "ToAPIs docs index",
			}[kind],
		);
		expect(result.findings[0].detail).toContain(
			baseline.pages.find((page) => page.url === url)?.sha256?.slice(0, 12) as string,
		);
	}
});

test("drift watches all three Nano Banana 2.1 Official continuation pins", () => {
	const pages = committedBaseline().pages;
	for (const [path, pin] of [
		["images/gemini-nano-banana-2.1-official/generation.md", nanoEvidence.generation],
		["tasks/image-status.md", nanoEvidence.imageStatus],
		["models.md", nanoEvidence.catalog],
	] as const) {
		const url = `https://docs.toapis.com/docs/en/api-reference/${path}`;
		expect(pages.filter((page) => page.url === url).map((page) => page.sha256)).toEqual([pin]);
	}
});

test("drift watches the H3, legacy Kling and Vidu Q3 frame guides at the signed digests", () => {
	const pages = committedBaseline().pages;
	for (const row of [h3FrameCandidates[0], ...klingFrameCandidates, ...viduFrameCandidates]) {
		const id =
			"framingNote" in row
				? "viduq3"
				: row.key.model === "kling-v2-6"
					? "kling-2-6"
					: row.key.model.toLowerCase();
		for (const [path, pin] of [
			[
				`videos/${id}/generation.md`,
				"framingNote" in row ? row.framingNote.page : row.followingNote.page,
			],
			["tasks/video-status.md", row.countNote.statusGuide],
			["errors.md", row.errors],
			["models.md", row.catalog],
		] as const) {
			const watched = pages.filter(
				(page) => page.url === `https://docs.toapis.com/docs/en/api-reference/${path}`,
			);
			expect(watched.map((page) => page.sha256)).toEqual([pin]);
		}
	}
});

test("Seedance 2 text and frame decisions bind the watched guides", () => {
	const pages = committedBaseline().pages;
	for (const { url, sha256 } of seedancePairGuides())
		expect(pages.filter((page) => page.url === url).map((page) => page.sha256)).toEqual([sha256]);
	expect(seedance2FrameCandidates).toHaveLength(4);
	expect(seedance2TextCandidates).toHaveLength(2);
	for (const {
		framingNote: { maker },
	} of seedance2TextCandidates)
		expect(pages.filter((page) => page.url === maker.url).map((page) => page.sha256)).toEqual([
			maker.sha256,
		]);
	for (const { source, countNote, framingNote } of [
		...seedance2FrameCandidates,
		...seedance2TextCandidates,
	]) {
		expect(framingNote.page).toBe(countNote.page);
		for (const [url, pin] of [
			[`${source}.md`, countNote.page],
			[
				"https://docs.toapis.com/docs/en/api-reference/tasks/video-status.md",
				countNote.statusGuide,
			],
		]) {
			expect(pages.filter((page) => page.url === url).map((page) => page.sha256)).toEqual([pin]);
		}
	}
});

test("drift watches each measured Flash edit source once at the digest used by Review", () => {
	const evidence = measuredFlashEvidence();
	const pages = committedBaseline().pages;
	const files = upstreamFiles();
	const baseline = fixtureBaseline(files);
	for (const [path, pin] of [
		["videos/seedance-2-5-flash/generation.md", evidence.page],
		["tasks/video-status.md", evidence.statusGuide],
		["videos/seedance/pricing.md", evidence.pricingGuide],
		["uploads/videos.md", evidence.uploadGuide],
	] as const) {
		const url = `https://docs.toapis.com/docs/en/api-reference/${path}`;
		const watched = pages.filter((page) => page.url === url);
		expect(watched).toMatchObject([{ kind: "toapis-guide", sha256: pin }]);
	}
	const url = "https://docs.toapis.com/docs/en/api-reference/uploads/videos.md";
	const original = "50 MB maximum";
	const [upload] = pages.filter((page) => page.url === url);
	const fixture = { ...upload, sha256: sha256(original) };
	const tracked = { ...baseline, pages: [...baseline.pages, fixture] };
	files[mirrorPath(url)] = original;
	expect(drift(tracked, reader(files)).findings).toEqual([]);
	files[mirrorPath(url)] = "25 MB maximum";
	expect(drift(tracked, reader(files)).findings).toMatchObject([
		{ change: "changed", source: "ToAPIs model guide", subject: url },
	]);
});

test("a ToAPIs descriptor page must still name or link the status route where its stub records it", () => {
	const files = upstreamFiles();
	const baseline = fixtureBaseline(files);
	const moved = baseline.pages.map((page) =>
		page.kind === "toapis-descriptor" ? { ...page, status: { names: [], links: [5] } } : page,
	);
	// The hash is unchanged, so only the status route reads differently from the record.
	const result = drift({ ...baseline, pages: moved }, reader(files));
	expect(result.findings).toEqual([
		{
			source: "ToAPIs descriptor page",
			change: "changed",
			subject: pages.descriptor,
			detail:
				"status route: names lines none, links lines 3; recorded names lines none, links lines 5",
		},
	]);
});

test("the committed baseline attaches the exact Kling verdicts to each watched pin", () => {
	const committed = committedBaseline();
	for (const model of ["kling-v2-6", "kling-v3"] as const) {
		const records = klingOperationEvidence.filter(({ key }) => key.model === model);
		const { url, sha256 } = records[0].source;
		expect(committed.pages.filter((page) => page.url === url)).toEqual([
			expect.objectContaining({ kind: "toapis-guide", sha256, klingEvidence: { model, records } }),
		]);
	}
});

test("Kling drift rejects duplicate, missing and malformed verdicts on its watched page", () => {
	const model = "kling-v2-6";
	const watched = committedBaseline().pages.find((page) => page.klingEvidence?.model === model);
	if (!watched?.klingEvidence) throw new Error("Missing watched Kling guide.");
	const { url } = watched;
	const { records } = watched.klingEvidence;
	const [alias, combo] = records;
	if (alias.state !== "alias" || combo.state !== "unsupported")
		throw new Error("Missing Kling regression fixtures.");

	const body = "# Changed guide\n";
	const files = { ...upstreamFiles(), [mirrorPath(url)]: body };
	const baseline = fixtureBaseline(files);
	const findings = (records: readonly KlingOperationEvidence[], watchedPage = watched) =>
		drift(
			{
				...baseline,
				pages: [...baseline.pages, { ...watchedPage, klingEvidence: { model, records } }],
			},
			reader(files),
		).findings;
	const changed = expect.objectContaining({
		change: "changed",
		subject: url,
		detail: expect.stringContaining("sha256"),
	});
	const unprojectable = (detail: string) =>
		expect.objectContaining({
			change: "unprojectable",
			subject: url,
			detail: expect.stringContaining(detail),
		});
	expect(findings(records)).toEqual([changed]);
	expect(findings([alias, alias])).toEqual([
		changed,
		unprojectable("duplicate Kling operation key"),
		unprojectable("missing Kling operation key"),
	]);
	expect(findings([alias])).toEqual([
		changed,
		unprojectable("expected 2 Kling operation records, found 1"),
		unprojectable("missing Kling operation key"),
	]);
	const wrongRoute = {
		...alias,
		key: { ...alias.key, route: "POST /v1/videos" },
	} as unknown as KlingOperationEvidence;
	expect(findings([wrongRoute, combo])).toEqual([
		changed,
		unprojectable("unexpected Kling operation key"),
		unprojectable("missing Kling operation key"),
	]);
	const wrongState = { ...combo, state: "pending" } as unknown as KlingOperationEvidence;
	expect(findings([alias, wrongState])).toEqual([
		changed,
		expect.objectContaining({
			detail: expect.stringContaining("expected verdict state unsupported, found pending"),
		}),
	]);
	expect(findings(records, { ...watched, sha256: sha256(body) })).toEqual([
		unprojectable("watched Kling guide differs from the reviewed pin"),
	]);
	expect(
		drift({ ...baseline, pages: [...baseline.pages, watched] }, reader(upstreamFiles())).findings,
	).toEqual([expect.objectContaining({ change: "unreadable", subject: url })]);
});

test("a source that could not be fetched fails rather than passing unseen", () => {
	for (const missing of [
		"capability-catalog.json",
		"llms.txt",
		"openapi/api-manual/two.json",
		mirrorPath(pages.list),
		mirrorPath(pages.catalog),
	]) {
		const files = upstreamFiles();
		const baseline = fixtureBaseline(files);
		delete files[missing];
		const result = drift(baseline, reader(files));
		expect(result.findings.some((finding) => finding.change === "unreadable")).toBe(true);
	}
});

test("the committed baseline watches every reviewed REST page, the ToAPIs index pages and each ToAPIs descriptor page", () => {
	const baseline = committedBaseline();
	const read = (file: string) => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
	const reviews = read("./sources/page-reviews.json");
	const retired = baseline.pages.filter((page) => page.note.startsWith("retired: "));
	const rest = baseline.pages.filter((page) => page.kind === "rest" && !retired.includes(page));
	const models = baseline.pages.filter((page) => page.kind === "poyo-model");
	expect([...rest, ...models].map(({ url, sha256 }) => ({ url, sha256 }))).toEqual(
		reviews.pages.map(({ url, sha256 }: WatchedPage) => ({ url, sha256 })),
	);
	// The docs pages whose retirement notices make Seedance 1.5 Pro's keys and, since 2026-12-10,
	// Veo 3.1 Fast's and Quality's provider unsupported. The Veo page also holds a question-10 review.
	expect(retired.map(({ kind, url, sha256, note }) => ({ kind, url, sha256, note }))).toEqual([
		{
			kind: "rest",
			url: "https://docs.poyo.ai/api-manual/video-series/seedance-1-5-pro.md",
			sha256: "fc23dae7dcda01958469c5b3887f944b077ec210b82554989e413c8c00d81e95",
			note: "retired: seedance-1.5-pro",
		},
		{
			kind: "rest",
			url: "https://docs.poyo.ai/api-manual/video-series/veo-3-1.md",
			sha256: "00defe0980940848b9872d11584f9eba09b9585389da90f5400d9d0417abdb94",
			note: "retired: veo3.1-fast, veo3.1-quality",
		},
	]);
	// G7: the 39 Poyo.ai model pages behind the video rows' one-output evidence, G8b's held
	// Vidu Q4 page and Seedream 5.0 Pro's image page. Seedance 1.5 Pro's left at its retirement.
	// MAGI-2's, Kling 3.0's, 3.0 Turbo's, O3's and 4.0's joined on 2026-12-10, and Nano Banana 3's,
	// watched for its disputed rates (its rendered page is watched as a REST page, by quoted sections).
	// Image Translator adds the public source limits.
	// HappyWan Standard and Prime share one model page.
	expect(models).toHaveLength(48);
	// G8: a model page whose frame-mode example binds an explicit ratio names that review too.
	expect(models.find((page) => page.url.endsWith("/models/seedance-2/llms.txt"))?.note).toEndWith(
		"; ratios: seedance-2 first-and-last-frame-to-video",
	);
	expect(models.every((page) => new URL(page.url).host === "poyo.ai")).toBe(true);
	expect(rest.find((page) => page.url.endsWith("/flux-3-klein.md"))?.note).toBe(
		"question 10: flux-3-klein prompt, flux-3-klein-edit prompt",
	);
	// A page reviewed for one-output evidence names that review, so a change to it fails drift
	// with what it was reviewed for.
	const pro = rest.find((page) => page.url.endsWith("/seedream-5-0-pro.md"));
	expect(pro?.note).toBe(
		"question 10: seedream-5.0-pro prompt, seedream-5.0-pro-edit prompt; one output: seedream-5.0-pro text-to-image silent, seedream-5.0-pro-edit reference-image-edit silent",
	);
	const changed = drift(baseline, (path) =>
		pro && path === mirrorPath(pro.url) ? "changed page" : undefined,
	);
	expect(changed.findings.find((finding) => finding.subject === pro?.url)?.detail).toContain(
		"one output: seedream-5.0-pro text-to-image silent",
	);
	// Unqualified manuals, model pages and rendered guides remain inventory evidence.
	const inventory = new Set(
		reviews.pages
			.filter((page: { inventoryOnly?: boolean }) => page.inventoryOnly)
			.map((page: WatchedPage) => page.url),
	);
	const added = rest.filter((page) => inventory.has(page.url));
	// Kling O3 Image's page backs elements on text and has no output example to validate.
	expect(added).toHaveLength(4);
	expect(
		added.filter((page) => page.quoted?.visibleHtml && page.quoted.sections?.length),
	).toHaveLength(1);
	// The conditional one-output pages, each at the digest read anonymously on 2026-11-27 and
	// re-read for the edit IDs on 2026-11-28, per operation. A page with no prompt question names
	// only its output review.
	const image = "https://docs.poyo.ai/api-manual/image-series";
	expect(
		rest
			.filter((page) => !inventory.has(page.url) && !page.note.startsWith("question 10"))
			.map(({ url, sha256, note }) => ({ url, sha256, note })),
	).toEqual([
		{
			url: `${image}/flux-3-1-image.md`,
			sha256: "0080c27e7b9edcae177ea339c9850982a11a4a560897db03eb2c1e768334ab39",
			note: 'one output: flux-3.1-image text-to-image "Each request generates one image", flux-3.1-image reference-image-edit "Each request generates one image", flux-3.1-image-fast text-to-image "Each request generates one image", flux-3.1-image-fast reference-image-edit "Each request generates one image"',
		},
		{
			url: "https://poyo.ai/models/flux-3-1-image",
			sha256: undefined,
			note: "watched: flux-3.1-image, flux-3.1-image-fast — published input and delivery limits",
		},
		{
			url: `${image}/muse-image-2.md`,
			sha256: "ce3c8d90c1fbcc006870ad7dfa6ecc8b90c42ed66b186c60fecab93cd561d141",
			note: 'one output: muse-image-2 text-to-image "Each request generates one image", muse-image-2 reference-image-edit "Each request generates one image"',
		},
		{
			url: "https://poyo.ai/models/muse-image-2",
			sha256: undefined,
			note: "watched: muse-image-2 — published input and delivery limits",
		},
		{
			url: "https://poyo.ai/models/muse-video-2",
			sha256: undefined,
			note: "watched: muse-video-2 — published input and delivery limits",
		},
		{
			url: "https://docs.poyo.ai/api-manual/video-series/pixverse-v7.md",
			sha256: "2bc2a5b2f940d09e31acb16a54c7635b8e4ed4127d0df12af4a0f097ed2f0418",
			note: expect.stringMatching(
				/^one output: pixverse-v7 text-to-video .*pixverse-v7 first-frame-to-video .*pixverse-v7 reference-to-video .*; references: pixverse-v7 reference_image_urls$/,
			),
		},
		{
			url: "https://poyo.ai/models/pixverse-v7",
			sha256: undefined,
			note: "watched: pixverse-v7 — published input and delivery limits",
		},
		{
			url: "https://docs.poyo.ai/api-manual/video-series/gemini-omni-1.1-flash.md",
			sha256: "28547c77d183b9d1121586cfbcecea54f9bb056e3a9dbbad6643508519aff78e",
			note: "watched: gemini-omni-1.1-flash — reference clip limits, output length and link rules",
		},
		{
			url: "https://docs.poyo.ai/api-manual/video-series/gemini-omni-1.2-flash.md",
			sha256: "4c08e0e576a3e32372972c5b9933181e44070e891cc9ddaa3d3d82f902ca7687",
			note: "watched: gemini-omni-1.2-flash — reference clip limits, output length and link rules",
		},
		{
			url: "https://docs.poyo.ai/api-manual/video-series/kling-4-5-preview.md",
			sha256: "17a42801d44acb584526605b52dd48cbce9850cab07628479c34647e3a9acab2",
			note: "watched: kling-4.5-preview — draft upgrade and generation modes",
		},
		{
			url: "https://poyo.ai/models/kling-4-5-preview",
			sha256: undefined,
			note: "watched: kling-4.5-preview — published input and delivery limits",
		},
		{
			url: "https://docs.poyo.ai/api-manual/video-series/runway-gen-4-5.md",
			sha256: "da1154ee5450678a65e1a69935312c8844006d1cbc1b5174219380fc91e2c748",
			note: "references: runway-gen-4.5 image_urls",
		},
		{
			url: translator.guide.url,
			sha256: translator.guide.sha256,
			note: 'one output: poyo-ai/image-translator image-translation "A finished task returns one translated image in `files` with `file_type: image`."',
		},
		{
			url: "https://docs.poyo.ai/api-manual/video-series/kling-4-0.md",
			sha256: "1ad2a061eed40744ec4874e58d13b6d6a0795e11e6df4ce1525e31f37d71a193",
			note: "references: kling-4.0 reference_image_urls",
		},
		{
			url: "https://docs.poyo.ai/api-manual/video-series/happywan.md",
			sha256: "f9930c26b9464ffc44cd2faefaa441fc170250d740f7f3060cd2ec8725c848a2",
			note: expect.stringMatching(
				/^one output: happywan text-to-video .*happywan-prime first-and-last-frame-to-video/,
			),
		},
		{
			url: `${image}/flux-2.md`,
			sha256: "e445ce3996cb10e2e52b677357f531a358903c2d0c59f253ce392501e7f96249",
			note: "one output: flux-2-flex text-to-image silent, flux-2-pro text-to-image silent, flux-2-flex-edit reference-image-edit silent, flux-2-pro-edit reference-image-edit silent",
		},
		{
			url: `${image}/flux-kontext.md`,
			sha256: "2144b427c5d82585b63ccb2d5646c5e6561d4d2679fce7a4d564f8f368f84547",
			note: "one output: flux-kontext-max text-to-image silent, flux-kontext-pro text-to-image silent, flux-kontext-max-edit reference-image-edit silent, flux-kontext-pro-edit reference-image-edit silent",
		},
		{
			url: `${image}/grok-imagine-image.md`,
			sha256: "1adf99ecad2dd4149b4115097338882a93c400385a5a474b20ac290422738a2e",
			note: "one output: grok-imagine-image text-to-image silent, grok-imagine-image reference-image-edit silent",
		},
		{
			url: `${image}/nano-banana-2-new.md`,
			sha256: "43f70c0c4b67a9307f914b3f2da57cb7938f17f8be0acb50c6647b5d2a0b8bcd",
			note: "one output: nano-banana-2-new text-to-image silent, nano-banana-2-official text-to-image silent, nano-banana-2-new-edit reference-image-edit silent, nano-banana-2-official-edit reference-image-edit silent",
		},
		{
			url: `${image}/nano-banana.md`,
			sha256: "26469f91178257db381b0172d46d15526cd26ca04a310bc26ce54b0328a90af5",
			note: "one output: nano-banana text-to-image silent, nano-banana-edit reference-image-edit silent",
		},
		{
			url: `${image}/wan-2-7-image.md`,
			sha256: "aa6e227dd3d2908ba12d5e546ab88d70c6c446ddaed77ef2576cf06d019a8b6f",
			note: "rule constraints: wan-2.7-image size",
		},
		{
			url: `${image}/wan-2-7-image-pro.md`,
			sha256: "3b617373a06ad8859f87cb5952594323fa3bc16b4ada93bd7aac28affebd9a96",
			note: "rule constraints: wan-2.7-image-pro size",
		},
		// G8b: Seedance 2's docs page, whose Seedance 2 Fast reference example binds its ratio.
		{
			url: "https://docs.poyo.ai/api-manual/video-series/seedance-2.md",
			sha256: "58e89ce6154b85d7b7b161cc950ff0c5c4cbc08c75b46859f1499072686890f7",
			note: "ratios: seedance-2-fast reference-to-video",
		},
		{
			url: "https://docs.poyo.ai/api-manual/video-series/seedance-2-mini.md",
			sha256: "172872bf5e9f9e2e29cd15564f9dc206eddd30b13f39dd507156c110e440b800",
			note: "watched: seedance-2-mini — text Auto and its listed ratios",
		},
		{
			url: `${image}/gpt-image-2.md`,
			sha256: "991a81b61c8f85cfd76ae64ec31d3110f0c879ca5c9e8dd3ed9c95f28ffa0c45",
			note: 'one output: gpt-image-2 text-to-image "Each request returns a single image.", gpt-image-2-edit reference-image-edit "Each request returns a single image."; rule constraints: gpt-image-2 size',
		},
		...(
			[
				[
					"gpt-image-2-5-flare",
					"gpt-image-2.5-flare",
					"b33566c22ce42c9430279db537edeb7b20712210d64bc32032b81697d91ea9b3",
				],
				[
					"gpt-image-2-5-sunburst",
					"gpt-image-2.5-sunburst",
					"7689c95d7174e0757b486cf27957a0c9c29f8c1b66f3164ffccc723424444a07",
				],
				[
					"gpt-image-2-6-flare",
					"gpt-image-2.6-flare",
					"73dbf36980eedbf1b256727a65300fe4f6b55fbda72d07397db8d2d3a0bd083a",
				],
				[
					"gpt-image-2-6-sunburst",
					"gpt-image-2.6-sunburst",
					"c576a0740c0004053cd8585224e26732c772752371d371cb313abb2bfc048f1f",
				],
			] as const
		).map(([slug, model, sha256]) => ({
			url: `${image}/${slug}.md`,
			sha256,
			// G6: each docs page allows auto with any resolution, which the billing note refuses.
			note: `disputed: ${model} size`,
		})),
		{
			url: `${image}/nano-banana-2-1.md`,
			sha256: "1020e61a35efc681744319672d46d100dfaae0ad08280ad95f6f05e2fd8e6ca2",
			note: "one output: nano-banana-2.1 text-to-image silent, nano-banana-2.1 reference-image-edit silent",
		},
		// G6b: shared guide role, localized mask, guide count and large-mask fallback.
		{
			url: `${image}/ideogram-v4-6-edit.md`,
			sha256: "486e5ffadcdac0b4340ceb57df23499519a653d64fbd06da8a2ede72fddbcd55",
			note: "rule constraints: ideogram-v4.6-edit reference_image_urls, ideogram-v4.6-edit edit_precision, ideogram-v4.6-edit size, ideogram-v4.6-edit context_window; roles: ideogram-v4.6-edit image_urls, ideogram-v4.6-edit mask_url, ideogram-v4.6-edit reference_image_urls",
		},
		// G13b: Kling Image 4.0's 8K size, PNG output and timing, which the 8K profile rests on.
		{
			url: `${image}/kling-4-0-image.md`,
			sha256: "7231163a89a4e449de52dcb3230b5d4de7b9f205d901d58a25ce7d5a8c87fbe7",
			note: "rule constraints: kling-4.0-image kling_elements, kling-4.0-image resolution",
		},
		// G8: H3 Max's and H3 Max Turbo's image modes, which follow the starting frame (T4, T5).
		{
			url: "https://docs.poyo.ai/api-manual/video-series/h3-max.md",
			sha256: "eeb89cf4bd940e772cd1f6286d34d9028eb5f79f88e47ccd905d2b3d4193b646",
			// G8b: its reference ratios, order and naming, which H3 Max's reference note quotes.
			note: "following: h3-max; references: h3-max reference_image_urls; ratios: h3-max reference-to-video",
		},
		{
			url: "https://docs.poyo.ai/api-manual/video-series/h3-max-turbo.md",
			sha256: "725226b2f29c0e567028c4ddf3d5c60500d98cc5650938bfa29fd5c87e6775df",
			note: "following: h3-max-turbo",
		},
		// G8: PixVerse V6 Max's image-to-video mode, which gives its one image the starting role.
		{
			url: "https://docs.poyo.ai/api-manual/video-series/pixverse-v6-max.md",
			sha256: "63f98400bf898f2e2bdf3a2d176895736f32ef8786260cc55be32c7c4c1c76bb",
			note: "following: pixverse-v6-max; roles: pixverse-v6-max image_urls",
		},
		// G8b: Happy Horse's reference mode, whose order and naming its reference note quotes.
		{
			url: "https://docs.poyo.ai/api-manual/video-series/happy-horse.md",
			sha256: "fe5d8d3e92e1cc5035fbf632f16627b54ae81a63e61965640006427a9e775a20",
			note: "references: happy-horse reference_image_urls",
		},
		// 31c3c39: MAGI-2's and Nano Banana 3's one-output sentences, recorded with no output note.
		{
			url: "https://docs.poyo.ai/api-manual/video-series/magi-2.md",
			sha256: "fe807ae794df5ca7bc64787e775bdd8119819e358e3ae8a552aa4d99b5747b3c",
			note: `one output: ${[
				"text-to-video",
				"first-frame-to-video",
				"first-and-last-frame-to-video",
				"reference-to-video",
			]
				.map(
					(operation) =>
						`magi-2 ${operation} ${JSON.stringify("A finished task returns one MP4 file: H.264 video at 25 fps with an AAC stereo audio track when `generate_audio` is `true`.")}`,
				)
				.join(", ")}; references: magi-2 reference_image_urls`,
		},
		{
			url: `${image}/nano-banana-3.md`,
			sha256: "5488b2e7d3e51e8cd84575be8205ae20e6c39fa1dcc6febad3b153c6689ef16c",
			note: `one output: ${["text-to-image", "reference-image-edit"]
				.map(
					(operation) =>
						`nano-banana-3 ${operation} ${JSON.stringify('Each request returns one image with `file_url` and `file_type: "image"` once the task status reaches `finished`.')}`,
				)
				.join(", ")}`,
		},
		...Object.entries<string>(read("../../docs/media-catalog.v1.json").providers.poyo.sources)
			.filter(([id]) => id.startsWith("midjourney"))
			.map(([, url]) => ({
				url,
				sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
				note: "watched: Midjourney operation and output evidence",
			})),
		// Nano Banana 3's rendered model page, watched by its quoted sections for its 8K sizes and rates.
		{
			url: "https://poyo.ai/models/nano-banana-3",
			sha256: undefined,
			note: "watched: nano-banana-3 8K sizes and 4K and 8K rates",
		},
		// The sources behind elements on Kling O1 and O3 edits. The host schemas pin those fields alone.
		{
			url: `${image}/kling-o1.md`,
			sha256: "e70da87f1b3cd465577e24a8affd0cbf622a812229f107d033134e07b97b6e30",
			note: "watched: kling-o1-image-edit elements",
		},
		{
			url: `${image}/kling-o3.md`,
			sha256: "291dba58aba0677f5704cd322373af7f9f3641c483feea4ed6827442993132f4",
			note: "watched: kling-o3-image-edit elements",
		},
		{
			url: "https://kling.ai/document-api/api/image/o1/image-generation/create-image-generation.md",
			sha256: "ca9ece8cc84bb66c70aef3b63d991bc345dedc1abbf404d1509cec232710dcb2",
			note: "watched: Kling O1 image and element total",
		},
		{
			url: "https://kling.ai/document-api/api/image/o1/elements/create-element.md",
			sha256: "520769ea55d73ef7687f7e265beb2a3ffe72360a5b4e147c0dcf4440f9070a58",
			note: "watched: Kling O1 element views and file limits",
		},
		{
			url: "https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/kling-image/o1",
			sha256: "30c3685852d1110766c53c110a23479e587f45ea178827db87ff17f3b1e5a8ea",
			note: "watched: Kling O1 inline element total and file limits",
		},
		{
			url: "https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/kling-image/o3/image-to-image",
			sha256: "b6cea4c7406d0df3ef1bd0ab62ec4b44e91c38210c0638a674152d29555b245f",
			note: "watched: Kling O3 inline element views and file limits",
		},
		{
			url: "https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/kling-image/o3/text-to-image",
			sha256: "47c6ff4148af50e912ecb12a4c66c56069f54570531df9b2a40a34ab0088beba",
			note: "watched: Kling O3 elements without an ordinary image",
		},
		{
			url: "https://kling.ai/document-api/api/video/3-0-omni/image-to-video/create-image-to-video.md",
			sha256: "805430c9bd87d489092ceff14df62d7fa9e1b18491126bf7d4266d738958945a",
			note: "watched: kling-3.0/standard pair subjects — element total and the example with both frames",
		},
		{
			url: "https://kling.ai/document-api/api/video/3-0-omni/elements/create-element.md",
			sha256: "f746033cb5334b6df35c025e4597df087ec8c0a4381fbc882f2cfe603781f329",
			note: "watched: kling-3.0/standard pair subjects — description limit and video guidance",
		},
		{
			url: "https://kling.ai/quickstart/klingai-element-library-3-user-guide",
			sha256: undefined,
			note: "watched: kling-3.0/standard pair subjects — elements must appear in the frames",
		},
	]);
	// The ledger's ToAPIs model list and public catalog and the docs index, as Markdown, at the
	// digests G10a read on 2026-12-04, then each descriptor's page at the digest it binds.
	const ledger = read("../../docs/media-catalog.v1.json").providers.toapis.sources;
	const toapis = read("./sources/toapis-pages.json");
	expect(toapis.accessed).toBe("2026-12-23");
	expect(toapis.pages.catalog.accessed).toBe("2026-12-23");
	// Model guides on toapis.com embed their fetch time and are not watched.
	const inventoryWatched = baseline.pages.filter(({ note }) => note.startsWith("G11a inventory: "));
	expect(inventoryWatched).toHaveLength(38);
	expect(inventoryWatched.every(({ kind }) => kind === "toapis-guide")).toBe(true);
	expect(new Set(inventoryWatched.map(({ url }) => url)).size).toBe(38);
	for (const [model, sha256] of [
		["magi-2", "28e6d67afe16661511ff714f1ef85beb2a4c4a84513d94a248c05cbd1612c8a3"],
		["muse-video-2", "bd8b8d3e3e7bea42a7a61d5035ceac886ba570a6c609eaf3666a4326d9189c4a"],
		["seedance-2-6", "a7dcf70580096a4a70dbeb02381208d7514061a498a98a03e375c9992ecbdfa8"],
		["seedance-2-6-flash", "619bde75ef0404012e84e194c2f819573a65bc2f6db4a6d6286e186e84762430"],
	])
		expect(inventoryWatched.find(({ url }) => url === `${ledger[model]}.md`)).toMatchObject({
			sha256,
			note: `G11a inventory: ${model}`,
		});
	expect(inventoryWatched.find(({ url }) => url.includes("/happywan/"))).toMatchObject({
		sha256: "ba08391f4efbaf40d0764da658b373a081f4a41084c0b73ed9a1fdf522dc6a56",
		note: "G11a inventory: happywan, happywan-prime",
	});
	expect(inventoryWatched.find(({ url }) => url.includes("/minimax-h3/"))).toMatchObject({
		sha256: "82b777cdef26df159938ce3fa9f602e21faf26f5341872701fdc8f0cb0e688e3",
		note: "G11a inventory: MiniMax-H3, MiniMax-H3-Highspeed, MiniMax-H3-Lite, MiniMax-H3-Max, MiniMax-H3-Max-Turbo",
	});
	expect(inventoryWatched.find(({ url }) => url.includes("/wan3.0/"))?.sha256).toBe(
		"98ab2eeaa29b75026411d646bf25ac8f4b3c8f082ff189fa2cd179bba541ea70",
	);
	// The 308 is pinned as its status and Location, and drift never follows it.
	const redirect = {
		status: 308,
		location: "/docs/en/api-reference/videos/seedance-2-ext/generation.md",
	};
	expect(inventoryWatched.find(({ url }) => url.includes("/seedance-2-fast-ext/"))).toEqual({
		kind: "toapis-guide",
		url: "https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-fast-ext/generation.md",
		sha256: sha256(redirectText(redirect)),
		note: "G11a inventory: seedance-2-fast-ext",
		redirect,
	});
	for (const url of [
		"seedance-2-5-flash/generation.md",
		"seedance-2-ext/generation.md",
		"seedance-2-5-ext/generation.md",
		"sora2/generation.md",
	])
		expect(inventoryWatched.some((page) => page.url.endsWith(`/videos/${url}`))).toBe(true);
	expect(inventoryWatched.some(({ url }) => new URL(url).host !== "docs.toapis.com")).toBe(false);
	const museRedirect = {
		status: 308,
		location: "/docs/en/api-reference/images/muse-image-2/generation.md",
	};
	expect(
		baseline.pages
			.filter(
				(page) => !["rest", "poyo-model", "frame-source", "evidence-source"].includes(page.kind),
			)
			.map(({ kind, url, sha256 }) => ({ kind, url, sha256 })),
	).toEqual([
		{
			kind: "toapis-model-list",
			url: `${ledger.keyList}.md`,
			sha256: "143a9bf1686d6438a2787b9ac86334c2b6aa8180c7ff4229d97972ad1c64bd1b",
		},
		{
			kind: "toapis-catalog",
			url: `${ledger.snapshot}.md`,
			sha256: "d8d9ce3063377198778c00a60863c0fea6dbfc43d367d4f94ade7b33f7193111",
		},
		{
			kind: "toapis-index",
			url: "https://docs.toapis.com/docs/en.md",
			sha256: "243eb7accb971c1a3aaf732225465a9be0468e02b0bc193dc18ced4c788bca0a",
		},
		{
			kind: "toapis-index",
			url: "https://docs.toapis.com/llms.txt",
			sha256: "e06b1b24c1ec6f8a165ef13b96d7036627adc3d560c8b329cf2172d45a1d8745",
		},
		{
			kind: "toapis-guide",
			url: "https://docs.toapis.com/docs/en/api-reference/uploads/images.md",
			sha256: "add2b17523bc964d0dc7503f90d2c37742064b76788de4dd08b24b17d8778199",
		},
		{
			kind: "toapis-guide",
			url: "https://docs.toapis.com/docs/en/api-reference/tasks/image-status.md",
			sha256: "6dca954ba6183d5f22e30727f51f420ba2dcfe80988aca5ee2e14d9925e81a6f",
		},
		{
			kind: "toapis-guide",
			url: "https://docs.toapis.com/docs/en/api-reference/videos/seedance-2/generation.md",
			sha256: "8159090d1eb1c2edf73506cc587f07d01f020eb92e625ab928a6c98d8b916950",
		},
		{
			kind: "toapis-guide",
			url: "https://docs.toapis.com/docs/en/api-reference/tasks/video-status.md",
			sha256: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
		},
		{
			kind: "toapis-guide",
			url: "https://docs.toapis.com/docs/en/api-reference/errors.md",
			sha256: "73bdf2e2257cdfcbf1bad06ed16c5b53f17e95a9fe70c7c10bcec239b5c80e1a",
		},
		{
			kind: "toapis-guide",
			url: "https://docs.toapis.com/docs/en/api-reference/videos/seedance/pricing.md",
			sha256: "cda43173850fc52508115592aef3f716e2a74e49676d0cbc09ee18319691e5cf",
		},
		{
			kind: "toapis-guide",
			url: "https://docs.toapis.com/docs/en/api-reference/uploads/videos.md",
			sha256: "979b4fdb7814d6fa15be35f57ba7338aafd433b6b48994304e5f8dd5beb400ff",
		},
		{
			kind: "toapis-guide",
			url: "https://docs.byteplus.com/docs/en/modelark/create-video-generation-task-api.md",
			sha256: "ce326d09e8ea55343bd08bdca15bb1ec3f3fc2d66d749921de0cb9ea28df9281",
		},
		{
			kind: "toapis-guide",
			url: "https://docs.toapis.com/docs/en/api-reference/videos/kling-2-6/generation.md",
			sha256: "891de742631e9a53fe5945baa08685d60e614da1da486e3e3268fedcd62ee6d5",
		},
		{
			kind: "toapis-guide",
			url: "https://docs.toapis.com/docs/en/api-reference/videos/kling-v3/generation.md",
			sha256: "ab1fdbf93bf13b8e3e5f048e19b4abaad488c54cacf096173a8791be972e43c7",
		},
		{
			kind: "toapis-descriptor",
			url: "https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5/generation.md",
			sha256: "93674d2be4334d7e899bb08970e8937b7ac562f9ab42bf4a1d39449fd2715a47",
		},
		{
			kind: "toapis-guide",
			url: "https://docs.toapis.com/docs/en/api-reference/videos/dashscope/video-synthesis.md",
			sha256: "fa17432b1fa3ddd653fb0e15c12ddae2d81f2129f5d25337c5aa992b06f5a882",
		},
		{
			kind: "toapis-guide",
			url: "https://docs.toapis.com/docs/en/api-reference/videos/dashscope/get-task.md",
			sha256: "b95d1fa1cd589298bf190f6cd5f1684aa3c45911ee4c62f1e66fd39b396dde5e",
		},
		{
			kind: "toapis-guide",
			url: "https://docs.toapis.com/docs/en/api-reference/images/midjourney/upscale.md",
			sha256: "17e956e1af12057c68f5beb6047517d63f8dce06fef75baaad2d7c13017331f4",
		},
		{
			kind: "toapis-guide",
			url: "https://docs.toapis.com/docs/en/api-reference/images/midjourney/video.md",
			sha256: "de59803b7e3f6c75073fa564b0d6dd6aaa3f75d308cfbd14f8615593868617ba",
		},
		{
			kind: "toapis-guide",
			url: "https://docs.toapis.com/docs/en/api-reference/images/midjourney/remix.md",
			sha256: "07e130000a0680f896e336dc8b3f3e00b31e7c0cb4016c6afea6c58e70fa123c",
		},
		{
			kind: "toapis-guide",
			url: "https://docs.toapis.com/docs/en/api-reference/images/muse-image/generation.md",
			sha256: sha256(redirectText(museRedirect)),
		},
		...["4.0", "4.5"].map((version) => ({
			kind: "toapis-guide" as const,
			url: `https://docs.toapis.com/docs/en/api-reference/images/seedream-${version}/generation.md`,
			sha256: sha256(
				redirectText({
					status: 308,
					location: "/docs/en/api-reference/images/seedream-5.0/generation.md",
				}),
			),
		})),
		{
			kind: "toapis-descriptor",
			url: "https://docs.toapis.com/docs/en/api-reference/images/seedream-5.5/generation.md",
			sha256: "fe5805e163b2e64116a9965e191eb59ce389980086dd89f973bd6f3c7c903226",
		},
		...toapisPages
			.filter(
				(page) =>
					![
						"muse-image",
						"doubao-seedream-4-0",
						"doubao-seedream-4-5",
						"doubao-seedream-5-0-lite",
					].includes(page.models[0]),
			)
			.map((page) => ({
				kind: "toapis-descriptor" as const,
				url: `${page.url}.md`,
				sha256: page.markdownSha256,
			})),
		...inventoryWatched.map(({ kind, url, sha256 }) => ({ kind, url, sha256 })),
	]);
	expect(
		baseline.pages.find(
			(page) =>
				page.url ===
				"https://docs.toapis.com/docs/en/api-reference/images/muse-image/generation.md",
		)?.redirect,
	).toEqual(museRedirect);
	expect(
		baseline.pages.find(
			(page) =>
				page.url ===
				"https://docs.toapis.com/docs/en/api-reference/videos/muse-video/generation.md",
		)?.redirect,
	).toEqual({ status: 308, location: "/docs/en/api-reference/videos/muse-video-2/generation.md" });
	expect(
		baseline.pages.find(
			(page) =>
				page.url ===
				"https://docs.toapis.com/docs/en/api-reference/images/muse-image-2/generation.md",
		),
	).toMatchObject({
		kind: "toapis-descriptor",
		sha256: "75629e9bc8161eaafd8dfbe16953fde0decf7a90870886cab22e55b77be0ca3e",
		status: { names: [], links: [126, 228] },
	});
	// A stub's recorded status-route lines travel with its watched page.
	expect(baseline.pages.find((page) => page.url === `${toapisPages[0].url}.md`)?.status).toEqual({
		names: [],
		links: [],
	});
	// Every page but a quoted one is watched at its digest; a quoted page reads at least one quote
	// or section, and has no digest to fall back on.
	for (const page of baseline.pages)
		if (page.quoted) {
			const { quotes, sections = [] } = page.quoted;
			expect(quotes.length + sections.length).toBeGreaterThan(0);
			if (quotes.length === 0) expect(page.sha256).toBeUndefined();
			for (const { sha256: digest } of sections) expect(digest).toMatch(/^[0-9a-f]{64}$/);
		} else expect(page.sha256).toMatch(/^[0-9a-f]{64}$/);
	expect(sha256(baseline.catalog)).toBe(record.catalog.projectionSha256);
	expect(sha256(baseline.openapi)).toBe(record.openapi.projectionSha256);
	// Every kind of page is watched, so the report names nothing as not yet covered.
	const missing = drift(baseline, () => undefined);
	expect(renderReport(missing)).not.toContain("Not yet covered");
	// Keep these examples visible even when the full report hits its display limit.
	const report = renderReport({
		findings: missing.findings.filter(({ source }) => source.startsWith("ToAPIs")),
	});
	expect(report).toContain(
		"ToAPIs descriptor page unreadable: `https://docs.toapis.com/docs/en/api-reference/images/seedream-5.5/generation.md`",
	);
	expect(report).toContain("ToAPIs docs index unreadable: `https://docs.toapis.com/docs/en.md`");
});

test("a re-pin check passes only when the pinned upstream reproduces the committed projections byte for byte", () => {
	const files = upstreamFiles();
	const baseline = fixtureBaseline(files);
	expect(repinCheck(baseline, reader(files))).toEqual([]);
	expect(renderReport({ findings: [] }, [], "repin")).toContain("**Reproduced.**");
	const edited = {
		...baseline,
		catalog: baseline.catalog.replace("fixture-video", "fixture-vide0"),
	};
	expect(
		repinCheck(edited, reader(files)).map(({ change, subject }) => `${change} ${subject}`),
	).toEqual([
		`changed ${baseline.record.catalog.file}`,
		"added fixture-video",
		"removed fixture-vide0",
	]);
	const stale = { ...baseline, openapi: `${baseline.openapi.trimEnd()} \n` };
	expect(repinCheck(stale, reader(files))[0]).toMatchObject({
		source: "OpenAPI projection",
		change: "changed",
	});
	const other = { ...files, "capability-catalog.json": `${files["capability-catalog.json"]} ` };
	expect(repinCheck(baseline, reader(other))[0]).toMatchObject({
		change: "unprojectable",
		detail: "The catalog does not match its recorded SHA-256.",
	});
});

test("mirror paths stay inside the mirror and on the expected hosts", () => {
	expect(mirrorPath("https://docs.poyo.ai/api-manual/a/b-1.2.md")).toBe(
		"pages/docs.poyo.ai/api-manual/a/b-1.2.md",
	);
	for (const url of [
		"http://docs.poyo.ai/a.md",
		"https://example.com/a.md",
		"https://docs.poyo.ai/../a.md",
		"https://docs.poyo.ai/a/%2e%2e/b.md",
		"https://docs.poyo.ai/a.md?x=1",
		"https://docs.poyo.ai/",
		"https://user@docs.poyo.ai/a.md",
		"https://user:secret@docs.poyo.ai/a.md",
	])
		expect(() => mirrorPath(url)).toThrow();
});

test("changed paths compare own keys only, so a prototype-named key still counts", () => {
	expect(changedPaths({}, JSON.parse('{"__proto__":{}}'))).toEqual(["__proto__"]);
	expect(changedPaths({ a: 1 }, { a: 1, constructor: 1 })).toEqual(["constructor"]);
	expect(changedPaths(JSON.parse('{"toString":{}}'), {})).toEqual(["toString"]);
});

test("the command line is parsed in order and refuses a missing or flag-like mirror", () => {
	expect(parseArgs([])).toEqual({ repin: false });
	expect(parseArgs(["--repin", "--mirror", "dir"])).toEqual({ repin: true, mirror: "dir" });
	expect(parseArgs(["--mirror", "dir", "--repin"])).toEqual({ repin: true, mirror: "dir" });
	for (const args of [
		["--mirror"],
		["--mirror", "--repin"],
		["--mirror", "-x"],
		["dir", "--mirror", "dir"],
		["--mirror", "a", "--mirror", "b"],
		["--repin", "--repin"],
		["--other"],
	])
		expect(parseArgs(args)).toBeUndefined();
	const run = Bun.spawnSync([
		process.execPath,
		new URL("./drift.ts", import.meta.url).pathname,
		"--mirror",
	]);
	expect(run.exitCode).toBe(2);
	expect(run.stderr.toString()).toContain("Usage:");
});

test("a mirror reader refuses absolute paths, traversal, links that leave the mirror and oversized files", () => {
	const base = mkdtempSync(join(tmpdir(), "siluet-drift-test-"));
	try {
		const [dir, outside] = [join(base, "mirror"), join(base, "outside")];
		mkdirSync(join(dir, "pages"), { recursive: true });
		mkdirSync(outside);
		writeFileSync(join(outside, "secret.txt"), "outside");
		writeFileSync(join(dir, "llms.txt"), "inside");
		writeFileSync(join(dir, "big.json"), "x".repeat(4 * 2 ** 20 + 1));
		symlinkSync(join(outside, "secret.txt"), join(dir, "capability-catalog.json"));
		symlinkSync(outside, join(dir, "pages", "docs.poyo.ai"));
		symlinkSync(join(dir, "llms.txt"), join(dir, "revision"));
		const read = readMirror(dir);
		expect(read("llms.txt")).toBe("inside");
		// A link that stays inside the mirror is read like the file it names.
		expect(read("revision")).toBe("inside");
		for (const path of [
			join(dir, "llms.txt"),
			"../outside/secret.txt",
			"capability-catalog.json",
			"pages/docs.poyo.ai/secret.txt",
			"big.json",
			"pages",
			"missing.json",
		])
			expect(read(path)).toBeUndefined();
	} finally {
		rmSync(base, { recursive: true });
	}
});

test("the head revision comes from the anonymous ref advertisement", () => {
	const line = (text: string) => `${(text.length + 4).toString(16).padStart(4, "0")}${text}`;
	const advertisement = `${line("# service=git-upload-pack\n")}0000${line(
		`${head} HEAD\0multi_ack symref=HEAD:refs/heads/main\n`,
	)}${line(`${head} refs/heads/main\n`)}0000`;
	expect(headRevision(advertisement)).toBe(head);
	expect(() => headRevision("0000")).toThrow("HEAD");
	expect(() => headRevision(`${line("not a ref\n")}0000`)).toThrow();
});

/** Serves the fixture upstream over a fake fetch, counting requests and recording headers. */
function fakeUpstream(files: Files, revision = pinned) {
	const advertise = (text: string) => `${(text.length + 4).toString(16).padStart(4, "0")}${text}`;
	const routes = new Map<string, string>([
		[
			"https://github.com/PoyoAPI/poyo-devtools.git/info/refs?service=git-upload-pack",
			`${advertise("# service=git-upload-pack\n")}0000${advertise(`${revision} HEAD\0agent=x\n`)}0000`,
		],
		[
			`https://raw.githubusercontent.com/PoyoAPI/poyo-devtools/${revision}/artifacts/capability-catalog.json`,
			files["capability-catalog.json"],
		],
		["https://docs.poyo.ai/llms.txt", files["llms.txt"]],
		["https://docs.poyo.ai/api-manual/one.json", files["openapi/api-manual/one.json"]],
		["https://docs.poyo.ai/api-manual/two.json", files["openapi/api-manual/two.json"]],
		[pages.rest, files[mirrorPath(pages.rest)]],
		[pages.descriptor, files[mirrorPath(pages.descriptor)]],
		[pages.list, files[mirrorPath(pages.list)]],
		[pages.catalog, files[mirrorPath(pages.catalog)]],
		[pages.index, files[mirrorPath(pages.index)]],
	]);
	if (files["pinned-capability-catalog.json"] !== undefined)
		routes.set(
			`https://raw.githubusercontent.com/PoyoAPI/poyo-devtools/${pinned}/artifacts/capability-catalog.json`,
			files["pinned-capability-catalog.json"],
		);
	const requests: { url: string; init: RequestInit }[] = [];
	const fetcher = async (url: string, init: RequestInit) => {
		requests.push({ url, init });
		const body = routes.get(url);
		return body === undefined ? new Response("missing", { status: 404 }) : new Response(body);
	};
	return { fetcher, requests };
}

test("an online run fetches anonymously into a fresh mirror and passes on an unchanged upstream", async () => {
	const files = upstreamFiles();
	const base = fixtureBaseline(files);
	const sharedPage = base.pages[0];
	const baseline: Baseline = {
		...base,
		pages: [...base.pages, { ...sharedPage, note: "separate evidence for the same page" }],
	};
	const { fetcher, requests } = fakeUpstream(files);
	const dir = mkdtempSync(join(tmpdir(), "siluet-drift-test-"));
	try {
		const failures = await fetchMirror(dir, baseline, { revision: "head", fetcher });
		expect(failures).toEqual([]);
		expect(requests.filter(({ url }) => url === sharedPage.url)).toHaveLength(1);
		for (const { init } of requests) {
			expect(new Headers(init.headers).has("authorization")).toBe(false);
			expect(init.redirect).toBe("error");
			expect(init.signal).toBeInstanceOf(AbortSignal);
		}
		const result = drift(baseline, readMirror(dir));
		expect(result.findings).toEqual([]);
		expect(result.head).toBe(pinned);
		// A re-pin fetch reads the pinned revision without asking for the head or the pages.
		const repinDir = mkdtempSync(join(tmpdir(), "siluet-drift-test-"));
		try {
			const before = requests.length;
			expect(await fetchMirror(repinDir, baseline, { revision: "pinned", fetcher })).toEqual([]);
			const repinUrls = requests.slice(before).map(({ url }) => url);
			expect(repinUrls.some((url) => url.includes("info/refs"))).toBe(false);
			for (const page of baseline.pages) expect(repinUrls).not.toContain(page.url);
			expect(repinCheck(baseline, readMirror(repinDir))).toEqual([]);
		} finally {
			rmSync(repinDir, { recursive: true });
		}
	} finally {
		rmSync(dir, { recursive: true });
	}
});

test("a page pinned as a redirect is fetched without following it and fails when its status or Location moves", async () => {
	const moved = "https://docs.toapis.com/docs/en/api-reference/videos/fixture-old/generation.md";
	const pin = { status: 308, location: "/docs/en/api-reference/videos/fixture-new/generation.md" };
	const files = upstreamFiles();
	const base = fixtureBaseline(files);
	const baseline: Baseline = {
		...base,
		pages: [
			...base.pages,
			{
				kind: "toapis-guide",
				url: moved,
				sha256: sha256(redirectText(pin)),
				note: "G11a inventory: fixture-old",
				redirect: pin,
			},
		],
	};
	for (const [answer, finding] of [
		[{ status: 308, location: pin.location }, undefined],
		[
			{ status: 301, location: pin.location },
			`answers 301 ${pin.location}, not 308 ${pin.location}; reviewed for G11a inventory: fixture-old`,
		],
		[
			{ status: 308, location: "/docs/en/api-reference/videos/other/generation.md" },
			`answers 308 /docs/en/api-reference/videos/other/generation.md, not 308 ${pin.location}; reviewed for G11a inventory: fixture-old`,
		],
		[
			{ status: 200, location: null },
			`answers 200, not 308 ${pin.location}; reviewed for G11a inventory: fixture-old`,
		],
	] as const) {
		const { fetcher } = fakeUpstream(files);
		const inits: RequestInit[] = [];
		const patched = async (url: string, init: RequestInit) => {
			if (url !== moved) return fetcher(url, init);
			inits.push(init);
			return new Response("# Page body", {
				status: answer.status,
				headers: answer.location === null ? {} : { location: answer.location },
			});
		};
		const dir = mkdtempSync(join(tmpdir(), "siluet-drift-test-"));
		try {
			expect(await fetchMirror(dir, baseline, { revision: "head", fetcher: patched })).toEqual([]);
			expect(inits).toHaveLength(1);
			expect(inits[0].redirect).toBe("manual");
			expect(new Headers(inits[0].headers).has("authorization")).toBe(false);
			const findings = drift(baseline, readMirror(dir)).findings;
			expect(findings).toEqual(
				finding === undefined
					? []
					: [{ source: "ToAPIs model guide", change: "changed", subject: moved, detail: finding }],
			);
		} finally {
			rmSync(dir, { recursive: true });
		}
	}
});

test("an online run fetches the pinned catalog only when the head catalog differs from it", async () => {
	const pinnedUrl = `https://raw.githubusercontent.com/PoyoAPI/poyo-devtools/${pinned}/artifacts/capability-catalog.json`;
	const baseline = fixtureBaseline();
	for (const [files, fetched] of [
		[upstreamFiles(), false],
		[movedCatalog([...items, entry("fixture-chat-2", "chat")]), true],
	] as const) {
		const { fetcher, requests } = fakeUpstream(files, head);
		const dir = mkdtempSync(join(tmpdir(), "siluet-drift-test-"));
		try {
			expect(await fetchMirror(dir, baseline, { revision: "head", fetcher })).toEqual([]);
			expect(requests.some(({ url }) => url === pinnedUrl)).toBe(fetched);
			const result = drift(baseline, readMirror(dir));
			expect(result.findings).toEqual([]);
			expect(result.notices?.length).toBe(fetched ? 2 : 0);
		} finally {
			rmSync(dir, { recursive: true });
		}
	}
});

test("a docs index that repeats a spec path or lists over 500 fails closed before any spec is fetched", async () => {
	const baseline = fixtureBaseline();
	for (const [paths, reason] of [
		[
			["/api-manual/one.json", "/api-manual/two.json", "/api-manual/one.json"],
			"repeats /api-manual/one.json",
		],
		[
			Array.from({ length: 501 }, (_, at) => `/api-manual/s${at}.json`),
			"lists 501 specs, over the limit of 500",
		],
	] as const) {
		const files = { ...upstreamFiles(), "llms.txt": index([...paths]) };
		const { fetcher, requests } = fakeUpstream(files);
		const dir = mkdtempSync(join(tmpdir(), "siluet-drift-test-"));
		try {
			const failures = await fetchMirror(dir, baseline, { revision: "head", fetcher });
			expect(failures.map((failure) => failure.reason)).toEqual([expect.stringContaining(reason)]);
			expect(
				requests.some(
					({ url }) => url.endsWith(".json") && url.startsWith("https://docs.poyo.ai/"),
				),
			).toBe(false);
			const finding = drift(baseline, readMirror(dir)).findings.find(
				({ source, change }) => source === "Poyo.ai docs index" && change === "unprojectable",
			);
			expect(finding?.detail).toContain(reason);
		} finally {
			rmSync(dir, { recursive: true });
		}
	}
});

/** A response body that counts reads and records whether it was cancelled. */
function trackedBody() {
	const state = { pulls: 0, cancelled: false };
	const body = new ReadableStream<Uint8Array>({
		pull(controller) {
			state.pulls += 1;
			controller.enqueue(new Uint8Array(64 * 1024));
		},
		cancel() {
			state.cancelled = true;
		},
	});
	return { body, state };
}

test("an online run refuses a declared oversized body before reading it and cancels a failed one", async () => {
	const files = upstreamFiles();
	const baseline = fixtureBaseline(files);
	for (const [status, headers, reason] of [
		[200, { "content-length": String(2 ** 20 + 1) }, "over the size limit"],
		[503, {}, "HTTP 503"],
	] as const) {
		const { fetcher } = fakeUpstream(files);
		const { body, state } = trackedBody();
		const patched = async (url: string, init: RequestInit) =>
			url === pages.rest ? new Response(body, { status, headers }) : fetcher(url, init);
		const dir = mkdtempSync(join(tmpdir(), "siluet-drift-test-"));
		try {
			const failures = await fetchMirror(dir, baseline, { revision: "head", fetcher: patched });
			expect(failures).toEqual([{ url: pages.rest, reason }]);
			expect(state.cancelled).toBe(true);
			expect(state.pulls).toBeLessThanOrEqual(1);
		} finally {
			rmSync(dir, { recursive: true });
		}
	}
});

test("an online run stops at its overall deadline and reports every source it did not fetch", async () => {
	const baseline = fixtureBaseline();
	const hanging = (_url: string, init: RequestInit) =>
		new Promise<Response>((_, reject) =>
			init.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
		);
	const dir = mkdtempSync(join(tmpdir(), "siluet-drift-test-"));
	try {
		const started = Date.now();
		const failures = await fetchMirror(dir, baseline, {
			revision: "head",
			fetcher: hanging,
			deadlineMs: 50,
		});
		expect(Date.now() - started).toBeLessThan(5_000);
		expect(failures.map(({ url }) => url)).toEqual([
			"https://github.com/PoyoAPI/poyo-devtools.git/info/refs?service=git-upload-pack",
			"https://docs.poyo.ai/llms.txt",
			...baseline.pages.map((page) => page.url),
		]);
		for (const { reason } of failures) expect(reason).toContain("overall fetch deadline");
		expect(renderReport(drift(baseline, readMirror(dir)), failures)).toContain("### Not fetched");
	} finally {
		rmSync(dir, { recursive: true });
	}
});

test("an online run refuses a used directory, oversized or failed responses and unsafe spec paths", async () => {
	const files = upstreamFiles();
	const baseline = fixtureBaseline(files);
	const dir = mkdtempSync(join(tmpdir(), "siluet-drift-test-"));
	try {
		const { fetcher } = fakeUpstream(files);
		await fetchMirror(dir, baseline, { revision: "head", fetcher });
		await expect(fetchMirror(dir, baseline, { revision: "head", fetcher })).rejects.toThrow(
			"empty",
		);
	} finally {
		rmSync(dir, { recursive: true });
	}
	for (const [change, expected] of [
		[{ [pages.rest]: "x".repeat(2 ** 20 + 1) }, "size limit"],
		[{ "llms.txt": index(["/api-manual/one.json", "//example.com/two.json"]) }, "unsafe"],
		[{ "llms.txt": index(["/api-manual/../two.json"]) }, "unsafe"],
	] as const) {
		const { fetcher } = fakeUpstream(files);
		const patched = async (url: string, init: RequestInit) => {
			for (const [key, body] of Object.entries(change))
				if (url === key || (key === "llms.txt" && url === "https://docs.poyo.ai/llms.txt"))
					return new Response(body);
			return fetcher(url, init);
		};
		const target = mkdtempSync(join(tmpdir(), "siluet-drift-test-"));
		try {
			const failures = await fetchMirror(target, baseline, { revision: "head", fetcher: patched });
			expect(failures.map(({ reason }) => reason).join("\n")).toContain(expected);
			// Whatever failed is absent from the mirror, so the comparison reports it.
			expect(drift(baseline, readMirror(target)).findings.length).toBeGreaterThan(0);
		} finally {
			rmSync(target, { recursive: true });
		}
	}
	const target = mkdtempSync(join(tmpdir(), "siluet-drift-test-"));
	try {
		const failing = async () => new Response("no", { status: 503 });
		const failures = await fetchMirror(target, baseline, { revision: "head", fetcher: failing });
		expect(failures[0].reason).toContain("HTTP 503");
	} finally {
		rmSync(target, { recursive: true });
	}
});

/** The report's lines, each of which must start with text the report itself wrote. */
const reportLines = (report: string) => report.split("\n");
const ownLine = /^(|## .*|### .*|- .*|\*\*.*|Pinned: .*|Upstream head: .*)$/;

test("hostile catalog text stays inside one code span on its own finding line", () => {
	const hostile = "x``y\n**No drift.** [docs](https://example.com/)\u202e\n::error::spoofed";
	const files = {
		...upstreamFiles(),
		"capability-catalog.json": catalogText([...items, entry(hostile, "text2img")]),
	};
	const result = drift(fixtureBaseline(), reader(files));
	const report = renderReport(result);
	const escaped =
		"x``y\\u000A**No drift.** [docs](https://example.com/)\\u202E\\u000A::error::spoofed";
	expect(report).toContain(`- Poyo.ai catalog added: \`\`\`${escaped}\`\`\` (\`text2img\`)`);
	for (const line of reportLines(report)) expect(line).toMatch(ownLine);
	expect(reportLines(report).filter((line) => line.includes("No drift"))).toHaveLength(1);
	expect(reportLines(report).some((line) => line.trimStart().startsWith("::"))).toBe(false);
});

test("a hostile docs index line and error text are escaped and kept on one line", () => {
	const line = "- [`x`](/a.json)\r::error::spoofed \u2028**No drift.**";
	const files = { ...upstreamFiles(), "llms.txt": `## OpenAPI Specs\n\n${line}\n` };
	const report = renderReport(drift(fixtureBaseline(), reader(files)), [
		{ url: "/a\n::warning::x", reason: "HTTP 500\n::error::spoofed" },
	]);
	expect(report).toContain("\\u000D::error::spoofed \\u2028**No drift.**");
	expect(report).toContain("- `/a\\u000A::warning::x`: `HTTP 500\\u000A::error::spoofed`");
	for (const each of reportLines(report)) expect(each).toMatch(ownLine);
	expect(reportLines(report).some((each) => each.trimStart().startsWith("::"))).toBe(false);
});

test("hostile text cannot form the runner's legacy ##[ command anywhere in a line", () => {
	for (const hostile of ["x ##[error]spoofed", "##[add-mask]Drift", "###[warning]x"]) {
		const files = {
			...upstreamFiles(),
			"capability-catalog.json": catalogText([...items, entry(hostile, "text2img")]),
		};
		const report = renderReport(drift(fixtureBaseline(), reader(files)));
		expect(report).toContain("Poyo.ai catalog added");
		expect(report).not.toContain("##[");
	}
	expect(untrusted("a ##[error]b")).toBe("`a #\\u0023[error]b`");
});

test("a 4 MiB malformed catalog entry and a flood of findings keep the report small", () => {
	const files = {
		...upstreamFiles(),
		"capability-catalog.json": catalogText([{ model_id: 1, pad: "x".repeat(4 * 2 ** 20) }]),
	};
	const report = renderReport(drift(fixtureBaseline(), reader(files)));
	expect(report).toContain("malformed catalog entry");
	expect(report.length).toBeLessThan(4096);
	const flood = Array.from({ length: 5000 }, (_, at) => ({
		source: "OpenAPI spec",
		change: "added" as const,
		subject: `/${at}.json${"y".repeat(5000)}`,
		detail: "z".repeat(5000),
	}));
	const big = renderReport({ findings: flood }, [
		...Array.from({ length: 5000 }, () => ({ url: "u".repeat(5000), reason: "r".repeat(5000) })),
	]);
	expect(big).toContain("**Drift: 5000 findings.**");
	expect(big).toContain("- and 4900 more findings.");
	expect(big).toContain("- and 4900 more sources.");
	expect(big.length).toBeLessThan(128 * 1024);
});

test("drift watches gpt-image-2's page, whose one-output quote and size constraints are recorded", () => {
	const url = "https://docs.poyo.ai/api-manual/image-series/gpt-image-2.md";
	const page = committedBaseline().pages.find((candidate) => candidate.url === url);
	expect(page?.sha256).toBe("991a81b61c8f85cfd76ae64ec31d3110f0c879ca5c9e8dd3ed9c95f28ffa0c45");
});

test("drift watches kling-4.0-image's page, whose 8K output quotes are recorded and no output count", () => {
	const url = "https://docs.poyo.ai/api-manual/image-series/kling-4-0-image.md";
	const page = committedBaseline().pages.find((candidate) => candidate.url === url);
	expect(page?.sha256).toBe("7231163a89a4e449de52dcb3230b5d4de7b9f205d901d58a25ce7d5a8c87fbe7");
	expect(page?.note).toBe(
		"rule constraints: kling-4.0-image kling_elements, kling-4.0-image resolution",
	);
	const changed = drift(committedBaseline(), (path) =>
		path === mirrorPath(url) ? "changed page" : undefined,
	);
	expect(changed.findings.find((finding) => finding.subject === url)?.detail).toContain(
		"rule constraints: kling-4.0-image kling_elements, kling-4.0-image resolution",
	);
});

describe("Poyo.ai model pages (G7)", () => {
	const baseline = committedBaseline();
	const page = baseline.pages.find((entry) => entry.url.endsWith("/models/wan-3-0/llms.txt"));
	const body = modelPage;
	test("a model page is watched as its own kind, and only its exact path is accepted", () => {
		expect(page?.kind).toBe("poyo-model");
		expect(mirrorPath("https://poyo.ai/models/wan-3-0/llms.txt")).toBe(
			"pages/poyo.ai/models/wan-3-0/llms.txt",
		);
		// A rendered model page mirrors beside its slug's folder, never inside it.
		expect(mirrorPath("https://poyo.ai/models/nano-banana-3")).toBe(
			"pages/poyo.ai/models/nano-banana-3.html",
		);
		for (const url of [
			"https://poyo.ai/models/wan-3-0/",
			"https://poyo.ai/models/wan-3-0/other",
			"https://poyo.ai/models/wan-3-0?x=1",
			// A bare delimiter leaves `search` and `hash` empty but stays in the URL.
			"https://poyo.ai/models/nano-banana-3?",
			"https://poyo.ai/models/nano-banana-3#",
			"https://poyo.ai/models/nano-banana-3?#",
			"https://poyo.ai/models/wan-3-0/llms.txt?",
			"https://poyo.ai/pricing",
			"https://poyo.ai/models/wan-3-0/llms.txt?x=1",
			"https://poyo.ai/models/../llms.txt",
			"https://www.poyo.ai/models/wan-3-0/llms.txt",
			"http://poyo.ai/models/wan-3-0/llms.txt",
		])
			expect(() => mirrorPath(url)).toThrow("Refusing unsafe page URL");
	});
	test("a changed body is a finding, and so is each failed condition at an unchanged hash", () => {
		if (!page?.verdict) throw new Error("no wan-3-0 page");
		// Wan 3.0's review reads one sentence by hand, which the fixture body lacks.
		const watched = { ...page, verdict: { ...page.verdict, reviewed: [] } };
		const findings = (text: string, recorded = page.sha256) =>
			drift({ ...baseline, pages: [{ ...watched, sha256: recorded }] }, (path) =>
				path === mirrorPath(page.url) ? text : undefined,
			).findings.filter((finding) => finding.subject === page.url);
		expect(findings(body, sha256(body))).toEqual([]);
		expect(findings("changed")[0]?.change).toBe("changed");
		for (const fixture of Object.values(failingModelPages)) {
			const found = findings(fixture, sha256(fixture));
			expect(found).toHaveLength(1);
			expect(found[0].source).toBe("Poyo.ai model page");
		}
	});
	test("a recorded problem stays quiet, and only a problem that differs from it is reported (G8b)", () => {
		const held = body.replace(
			'"file_url": "https://storage.example.test/clip.mp4",\n        "file_type": "video"',
			'"file_url": "",\n        "file_type": "file"',
		);
		const recorded = "the example response's files array holds other than one video";
		const watched: WatchedPage = {
			kind: "poyo-model",
			url: "https://poyo.ai/models/example/llms.txt",
			sha256: sha256(held),
			note: "held page",
			verdict: { problems: [recorded], references: [recorded] },
		};
		const findings = (text: string) =>
			drift({ ...baseline, pages: [{ ...watched, sha256: sha256(text) }] }, (path) =>
				path === mirrorPath(watched.url) ? text : undefined,
			).findings.filter((finding) => finding.subject === watched.url);
		expect(findings(held)).toEqual([]);
		const worse = held.replace(
			"### Output Schema",
			"Reference to video returns up to 4 videos.\n\n### Output Schema",
		);
		expect(findings(worse).map(({ detail }) => detail)).toEqual([
			'reference-mode prose promises several outputs: "Reference to video returns up to 4 videos."',
		]);
	});

	test("an image page is re-read under the image modes, with its reviewed sentences", () => {
		const label = "Example Image Multiple Images:";
		const watched: WatchedPage = {
			kind: "poyo-model",
			url: "https://poyo.ai/models/example-image/llms.txt",
			sha256: sha256(imageModelPage),
			note: "image page",
			verdict: { problems: [], edits: [], media: "image", reviewed: [label] },
		};
		const findings = (text: string, verdict = watched.verdict) =>
			drift({ ...baseline, pages: [{ ...watched, verdict, sha256: sha256(text) }] }, (path) =>
				path === mirrorPath(watched.url) ? text : undefined,
			)
				.findings.filter((finding) => finding.subject === watched.url)
				.map(({ detail }) => detail);
		expect(findings(imageModelPage)).toEqual([]);
		// Without its review the label counts against both modes, and a second example image fails both.
		expect(findings(imageModelPage, { ...watched.verdict, reviewed: [] } as never)).toEqual([
			`text-to-image prose promises several outputs: ${JSON.stringify(label)}`,
			`edit prose promises several outputs: ${JSON.stringify(label)}`,
		]);
		const edit = imageModelPage.replace(
			"Generate or edit still images.",
			"Editing returns up to 4 images.",
		);
		expect(findings(edit)).toEqual([
			'edit prose promises several outputs: "Editing returns up to 4 images."',
		]);
		// A reviewed sentence the page drops is reported, so a stale review never quiets a new one.
		expect(findings(imageModelPage.replace(label, "Example Image Poster:"))).toEqual([
			`reviewed sentence no longer on the page: ${label}`,
		]);
	});

	test("Vidu Q4's and Wan 3.0's recorded problems are their pages' verdicts (G8b)", () => {
		const verdict = (slug: string) =>
			baseline.pages.find((entry) => entry.url === `https://poyo.ai/models/${slug}/llms.txt`)
				?.verdict;
		expect(verdict("vidu-q4")?.problems).toContain(
			"the example response's files array holds other than one video",
		);
		// Wan 3.0's one reference-mode sentence that counts videos counts the input's, read by hand.
		for (const slug of ["wan-3-0", "wan-3-0-video-prime"])
			expect(verdict(slug)).toMatchObject({
				references: [],
				reviewed: ["Reference or source videos for reference-to-video, up to 5 videos."],
			});
		expect(verdict("minimax-h3-max")).toEqual({ problems: [], frames: [], references: [] });
	});
});

test("the committed baseline attaches both digests for every reviewed video Markdown publication", () => {
	const { pages } = committedBaseline();
	for (const [url, publication] of Object.entries(videoMarkdownPublications)) {
		if (!publication) throw new Error(`Missing publication for ${url}`);
		expect(pages.find((page) => page.url === url)).toMatchObject({
			url,
			sha256: publication.pinned,
			publishedSha256: publication.published,
		});
	}
});

// Google's Gemini Omni delivery passage as read on 2026-12-11, markup removed.
const geminiDelivery =
	"When you configure &quot;delivery&quot;: &quot;uri&quot; in response_format , you must also specify gcs_uri . Omitting gcs_uri when &quot;delivery&quot; is &quot;uri&quot; returns a 400 INVALID_ARGUMENT error. Unary responses return the Cloud Storage URI in steps[].content[].uri and streaming responses return it in delta.uri . To return video bytes inline in the response instead, set &quot;delivery&quot;: &quot;inline&quot; and omit gcs_uri ( gcs_uri isn&#39;t supported when &quot;delivery&quot; is &quot;inline&quot; ). When inline delivery is used, video output is returned as a base64-encoded byte string alongside &quot;mime_type&quot;: &quot;video/mp4&quot; in steps[].content[].data (unary POST and GET ) or delta.data (SSE step.delta ). Unlike text or audio deltas, inline video isn&#39;t chunked across multiple step.delta events; each generated video is delivered as a single, complete base64 payload in one step.delta event. For large or high-resolution videos, use &quot;delivery&quot;: &quot;uri&quot; with gcs_uri to avoid large HTTP or single-event SSE response payloads.";

describe("evidence source pages", () => {
	const baseline = committedBaseline();
	const pages = baseline.pages.filter((page) => page.kind === "evidence-source");
	const omniMaker = {
		kind: "evidence-source",
		url: "https://kling.ai/document-api/api/video/3-0-omni/video-omni/create-omni-video.md",
		sha256: "8d31cf2f06a96c24971bdfe082fa0e0eec6545f779adc61eb7c81f78bc5ab928",
	};
	test("Kling’s Omni guide is watched in full for Siluet’s seven-reference cap", () => {
		const { url } = omniMaker;
		const watched = baseline.pages.filter((page) => page.url === url);
		const files = upstreamFiles();
		const fixture = { ...fixtureBaseline(files), pages: watched };
		files[mirrorPath(url)] = "Changed image limits";
		expect(drift(fixture, reader(files)).findings).toMatchObject([
			{ change: "changed", source: "Evidence source page", subject: url },
		]);
	});
	test("each measured Save limit's docs page is watched at the digest its record ran under", () => {
		expect(pages).toMatchObject([
			omniMaker,
			...evidenceSourcePages(baseline.pages.filter(({ kind }) => kind === "rest")),
		]);
		const measured = pages.filter(({ note }) => note.startsWith("measured Save: "));
		expect(measured).toEqual([
			{
				kind: "evidence-source",
				url: "https://docs.poyo.ai/api-manual/video-series/wan2.2-text-to-video-fast.md",
				sha256: "6c3555aa59d1bd40b80a9ce8188bce5e99aac40c55ecfdd77a0541e574d0da61",
				publishedSha256: "be209e95627d03b531214927219009134c99f4058ab6e3ec161ee6263b65a540",
				note: "measured Save: wan2.2-text-to-video-fast text-to-video",
			},
		]);
		// A page that changes, such as one that comes to state an output length, is drift.
		const [page] = measured;
		const changed = drift(committedBaseline(), (path) =>
			path === mirrorPath(page.url) ? "Output length: 5 seconds." : undefined,
		);
		expect(changed.findings.some((finding) => finding.subject === page.url)).toBe(true);
	});

	test("Ideogram 4.6 edits share a single watched manual and OpenAPI document", () => {
		const {
			catalog,
			spec,
			specSha256,
			manual: { url, sha256 },
		} = ideogramMaskEvidence;
		expect(baseline.record.catalog).toMatchObject({
			revision: catalog.revision,
			upstreamSha256: catalog.sha256,
		});
		const manual = baseline.pages.filter((page) => page.url === url);
		expect(manual).toMatchObject([{ sha256 }]);
		expect(JSON.parse(baseline.openapi).manifest).toContainEqual({
			path: spec,
			sha256: specSha256,
		});
	});

	test("the translator OpenAPI digest is checked by the index without a second page fetch", () => {
		const { url, sha256 } = translator.openapi;
		const path = new URL(url).pathname;
		expect(new URL(path, baseline.record.openapi.index).href).toBe(url);
		expect(JSON.parse(baseline.openapi).manifest).toContainEqual({ path, sha256 });
		expect(baseline.pages.some((page) => page.url === url)).toBe(false);
		const result = drift({ ...baseline, pages: [] }, (file) =>
			file === "llms.txt" ? index([path]) : file === `openapi${path}` ? "Changed" : undefined,
		);
		expect(result.findings).toContainEqual(
			expect.objectContaining({ source: "OpenAPI spec", change: "changed", subject: path }),
		);
	});

	test("the translator watches the pinned catalog and three unique pages, including shared status", () => {
		expect(baseline.record.catalog).toMatchObject({
			revision: translator.catalog.revision,
			upstreamSha256: translator.catalog.sha256,
		});
		for (const { url, sha256 } of [translator.guide, translator.page, translator.status]) {
			const sources = baseline.pages.filter((page) => page.url === url);
			expect(sources).toHaveLength(1);
			expect(sources[0].sha256).toBe(sha256);
			// Layerize exercises drift on the shared status guide below.
			if (url === translator.status.url) continue;
			// The model guide's generic file example is evidence for neither image nor video output.
			const placeholder = modelPage.replace('"file_type": "video"', '"file_type": "file"');
			const result = drift({ ...baseline, pages: sources }, (path) =>
				path === mirrorPath(url) ? placeholder : undefined,
			);
			expect(result.findings.filter((f) => f.subject === url)).toEqual([
				expect.objectContaining({ change: "changed", detail: expect.stringMatching(/^sha256 /) }),
			]);
		}
	});
	test("layer model, OpenAPI, status and upload watching identifies an exact digest change", () => {
		const layers = pages.filter(
			({ note }) => note === "Poyo.ai Seedream 5.5 positioned layer contract",
		);
		expect(layers).toHaveLength(4);
		for (const page of layers) {
			const result = drift({ ...baseline, pages: [page] }, (path) =>
				path === mirrorPath(page.url) ? "Changed" : undefined,
			);
			expect(result.findings).toContainEqual(
				expect.objectContaining({
					source: "Evidence source page",
					change: "changed",
					subject: page.url,
				}),
			);
		}
	});

	test("each lifted WebM example's docs page states no container, and Google's Veo 3.1 and Gemini Omni sections state MP4", () => {
		const google = "https://docs.cloud.google.com/gemini/platform/models/veo/3-1-generate";
		const gemini =
			"https://docs.cloud.google.com/gemini/platform/models/video/generate-videos-from-text";
		expect(
			pages
				.filter(({ note }) => note.startsWith("example container: "))
				.map(({ url, sha256, note, quoted }) => ({
					url,
					sha256,
					note,
					sections: quoted?.sections?.length,
				})),
		).toEqual([
			{
				url: google,
				sha256: undefined,
				note: "example container: veo3.1-fast-official, veo3.1-quality-official, veo3.1-lite-official",
				sections: 11,
			},
			{
				url: "https://docs.poyo.ai/api-manual/video-series/omni-flash.md",
				sha256: "7c91129a9f2fe43953cc2738d27ee2eb296e5aa2aebd556398a2d0f88c67dc7e",
				note: "example container: omni-flash",
				sections: undefined,
			},
			// Poyo.ai's rendered page, which names Omni Flash as Google's Gemini Omni Flash.
			{
				url: "https://poyo.ai/models/omni-flash",
				sha256: undefined,
				note: "example container: omni-flash",
				sections: 2,
			},
			{
				url: gemini,
				sha256: undefined,
				note: "example container: omni-flash",
				sections: 3,
			},
		]);
		expect(mirrorPath(gemini)).toBe(
			"pages/docs.cloud.google.com/gemini/platform/models/video/generate-videos-from-text",
		);
		expect(mirrorPath("https://poyo.ai/models/omni-flash")).toBe(
			"pages/poyo.ai/models/omni-flash.html",
		);
		// Google's delivery passage is read whole, from the URI-delivery paragraph to the next heading:
		// a page whose inline delivery names another MIME type is drift, and so is one that adds a
		// URI-delivery format while the inline quote still stands.
		const omniPage = pages.find(({ url }) => url === gemini);
		const delivery = (uri = "") =>
			`<p>${geminiDelivery.replace("in delta.uri .", `in delta.uri .${uri}`)}</p> For more information about using Gemini Omni models`;
		const deliveryProblems = (body: string) =>
			omniPage?.quoted ? quoteProblems(body, omniPage.quoted) : ["not watched"];
		const passage = "section changed: When you configure &quot;delivery&quot;: &quot;uri&quot;";
		expect(deliveryProblems(delivery())).not.toContain(passage);
		expect(
			deliveryProblems(delivery().replace("&quot;video/mp4&quot;", "&quot;video/webm&quot;")),
		).toContain(passage);
		const uriFormat = deliveryProblems(delivery(" URI delivery writes a WebM file."));
		expect(uriFormat).toContain(passage);
		expect(uriFormat.filter((problem) => problem.startsWith("quote not found"))).toEqual([]);
		// The Gemini Omni model list is read as text, from its intro sentence to the Veo list's
		// heading: the page's inline style rule is not text, so a renamed CSS class is not drift, and
		// a model added to or dropped from the list is.
		const list = (ids: string, style = ".vertex-ai-not-ga-icon.google-symbols") =>
			`<p>The following models support generating video from a text prompt:</p>
			<p><strong>Gemini Omni</strong></p><devsite-expandable><h4>Click to expand supported models</h4>
			<ul>${ids}</ul></devsite-expandable>
			<style>\n  ${style} {\n    color: #747775;\n  }\n</style>
			<p><strong>Veo</strong></p><devsite-expandable><h4>Click to expand supported models</h4>
			<ul><li>veo-3.1-lite-generate-001</li></ul></devsite-expandable>`;
		const ids =
			"<li>gemini-omni-flash-preview <span>preview</span></li><li>gemini-omni-1.2-flash</li><li>gemini-omni-1.1-flash-preview <span>preview</span></li>";
		const models =
			"section changed: The following models support generating video from a text prompt:";
		expect(deliveryProblems(list(ids))).not.toContain(models);
		expect(deliveryProblems(list(ids, ".siluet-renamed-icon.google-symbols"))).not.toContain(
			models,
		);
		expect(deliveryProblems(list(`${ids}<li>gemini-omni-1.3-flash</li>`))).toContain(models);
		expect(deliveryProblems(list(ids.replace("<li>gemini-omni-1.2-flash</li>", "")))).toContain(
			models,
		);
		// The Veo docs page is already a reviewed REST page at the review's digest.
		expect(
			baseline.pages.find(
				({ kind, url }) =>
					kind === "rest" &&
					url === "https://docs.poyo.ai/api-manual/video-series/veo-3-1-official.md",
			)?.sha256,
		).toBe("22016a650e0cec0ba093b9b38718b236880506c507f6e679abe7da9a50cce1e2");
		expect(mirrorPath(google)).toBe(
			"pages/docs.cloud.google.com/gemini/platform/models/veo/3-1-generate",
		);
		// Google's page is read under each model ID by its MIME line, so a changed MIME type is drift
		// and a changed quota outside the watched sections is not.
		const page = pages.find(({ url }) => url === google);
		const body = (mime: string, quota = "4") =>
			["veo-3.1-generate-001", "veo-3.1-fast-generate-001", "veo-3.1-lite-generate-001"]
				.map(
					(id) =>
						`<p>Model ID ${id}</p> Maximum number of output videos per prompt: ${quota} <b>Supported MIME types:</b> ${mime} Prompt languages`,
				)
				.join("\n");
		const veoProblems = (text: string) =>
			page?.quoted ? quoteProblems(text, page.quoted) : ["not watched"];
		const mime = (id: string) => `Model ID ${id} › Supported MIME types`;
		expect(veoProblems(body("video/mp4", "4"))).not.toContain(
			`section changed: ${mime("veo-3.1-generate-001")}`,
		);
		expect(veoProblems(body("video/mp4", "2"))).toEqual(veoProblems(body("video/mp4", "4")));
		expect(veoProblems(body("video/webm"))).toContain(
			`section changed: ${mime("veo-3.1-generate-001")}`,
		);
		// A model ID whose MIME line is gone is not read from the next ID's.
		const withoutLite = body("video/mp4").replace(
			/(Model ID veo-3.1-lite-generate-001.*?)<b>Supported MIME types:<\/b> video\/mp4/,
			"$1",
		);
		expect(veoProblems(withoutLite)).toContain(
			`section not found: ${mime("veo-3.1-lite-generate-001")}`,
		);
		// Nor is the first or a middle ID's, its MIME and prompt-language rows both gone: each ID is
		// read only up to the next model heading, never into the next model's identical MIME line.
		for (const id of ["veo-3.1-generate-001", "veo-3.1-fast-generate-001"]) {
			const without = body("video/mp4").replace(
				new RegExp(`(Model ID ${id}<.*?)<b>Supported MIME types:</b> video/mp4 Prompt languages`),
				"$1",
			);
			expect(without).not.toBe(body("video/mp4"));
			expect(veoProblems(without)).toContain(`section not found: ${mime(id)}`);
		}
	});

	test("a docs page already watched by digest is not watched twice, for a measured Save as for a container review", () => {
		const url = "https://docs.poyo.ai/api-manual/video-series/wan2.2-text-to-video-fast.md";
		const digest = "6c3555aa59d1bd40b80a9ce8188bce5e99aac40c55ecfdd77a0541e574d0da61";
		const rest = (sha256: string): WatchedPage[] => [{ kind: "rest", url, sha256, note: "rest" }];
		expect(evidenceSourcePages(rest(digest)).some((page) => page.url === url)).toBe(false);
		expect(() => evidenceSourcePages(rest("0".repeat(64)))).toThrow(
			`${url} is recorded at two digests.`,
		);
	});
});

describe("frame source pages", () => {
	const pages = committedBaseline().pages.filter(
		(page) => page.kind === "frame-source" && !page.note.startsWith("C1 first frame:"),
	);
	test("FLUX 3.1 watches both Black Forest Labs pages and detects an API-only change", () => {
		const files = upstreamFiles();
		const fixture = fixtureBaseline(files);
		const pins = [
			[
				"flux_3_1/flux31_video_overview.md",
				"4c58de26936ed52b12c1b637845e45eb9289e8c03312d1c60d351b6c3fed2c8d",
			],
			[
				"api-reference/utility/generate-a-video-with-flux-3-1.md",
				"326dc8b7ea735cd26833d230944b91fe6581ee926abecab970925711913e3b1a",
			],
		].map(([path, digest]) => {
			const url = `https://docs.bfl.ml/${path}`;
			const watched = pages.filter((page) => page.url === url);
			expect(watched).toMatchObject([{ sha256: digest }]);
			expect(mirrorPath(url)).toBe(`pages/docs.bfl.ml/${path}`);
			files[mirrorPath(url)] = path;
			return { ...watched[0], sha256: sha256(path) };
		});
		const tracked = { ...fixture, pages: [...fixture.pages, ...pins] };
		expect(drift(tracked, reader(files)).findings).toEqual([]);
		const { url } = pins[1];
		files[mirrorPath(url)] = "Changed Auto rule";
		expect(drift(tracked, reader(files)).findings).toMatchObject([
			{ change: "changed", source: "Frame source page", subject: url },
		]);
		expect(() => mirrorPath(url.replace("3-1.md", "3-2.md"))).toThrow();
	});
	test("each frame bound's page is watched once, at its digest or by its quotes", () => {
		const shared = committedBaseline().pages.filter((page) => page.kind === "toapis-guide");
		expect(pages.map(({ url }) => url)).toEqual(frameSourcePages(shared).map(({ url }) => url));
		expect(new Set(pages.map(({ url }) => url)).size).toBe(pages.length);
		for (const { url, sha256 } of frameBounds.flatMap(({ sources }) => sources))
			expect(
				[...pages, ...shared]
					.filter((page) => page.url === url.split("#")[0])
					.map((page) => page.sha256),
			).toStrictEqual([sha256]);
		const quoted = pages.filter((page) => page.quoted).map(({ url }) => url);
		// BytePlus and Alibaba Cloud render a per-request trace ID into each page.
		expect(quoted).toEqual([
			"https://docs.byteplus.com/docs/en/modelark/model-pricing.md",
			"https://www.alibabacloud.com/help/en/model-studio/legacy-wan-text-to-video-api-reference",
			"https://www.alibabacloud.com/help/en/model-studio/wan3-video-generation-guide",
			"https://docs.byteplus.com/en/docs/modelark/create-video-generation-task-api",
			"https://www.alibabacloud.com/help/en/model-studio/happywan-video-generation-api-reference",
			"https://www.alibabacloud.com/help/en/model-studio/happywan-guide",
			"https://docs.cloud.google.com/gemini/platform/models/video/generate-videos-from-first-and-last-frames",
			"https://www.alibabacloud.com/help/en/model-studio/wan3-video-generation-api-reference",
			"https://docs.byteplus.com/en/docs/modelark/video-generation-tutorial",
		]);
		// A vendor's words on `auto` or a reference mode's ratio are watched like a bound's.
		for (const { url } of [
			...inputFollowing.flatMap(({ autoSources = [] }) => autoSources),
			...explicitRatios.flatMap(({ source }) => (source.kind === "vendor" ? source.sources : [])),
		])
			expect(
				(url === vertexVeo31.url ? evidenceSourcePages() : [...pages, ...shared]).filter(
					(page) => page.url === url,
				),
			).toHaveLength(1);
		const runway = pages.find((page) => page.url === "https://docs.dev.runwayml.com/api.md");
		expect(runway?.note).toBe(
			"frames: seedance-2, runway-gen-4.5, kling-3.0/pro, kling-3.0/standard, kling-o3/pro, kling-o3/standard, seedance-2-mini, seedance-2-fast, seedance-2.5, kling-o3/4K",
		);
		// A host's page at its digest: AI/ML API's Hailuo 02 (owner decisions, 2026-12-10).
		expect(pages.find((page) => page.url.startsWith("https://docs.aimlapi.com/"))?.sha256).toBe(
			"f5c7c8389936a1970cec78030c97f61078008b23c096bf11ed5c083215ea044f",
		);
	});
	test("a changed digest page is a finding naming the frames it bounds", () => {
		const page = pages.find((entry) => entry.url.endsWith("/2-6/text-to-video.md"));
		if (!page) throw new Error("no Kling 2.6 page");
		const findings = drift({ ...committedBaseline(), pages: [page] }, (path) =>
			path === mirrorPath(page.url) ? "changed page" : undefined,
		).findings.filter((finding) => finding.subject === page.url);
		expect(findings).toHaveLength(1);
		expect(findings[0].detail).toContain("reviewed for frames: kling-2.6");
	});
	test("a quoted page passes while its quotes stand in its section, and names each that does not", () => {
		const page: WatchedPage = {
			kind: "frame-source",
			url: "https://docs.byteplus.com/fixture",
			note: "frames: fixture",
			quoted: {
				quotes: ["|720p |16:9 |1248×704 |", "1280*720 ：16:9。"],
				section: { from: "## A", to: "##" },
			},
		};
		const check = (text: string) =>
			drift({ ...committedBaseline(), pages: [page] }, (path) =>
				path === mirrorPath(page.url) ? text : undefined,
			)
				.findings.filter((finding) => finding.subject === page.url)
				.map(({ detail }) => detail);
		const inside = "## A\n|720p |16:9 |1248×704 |<li><code>1280*720</code>：16:9。</li>\n## B\n";
		expect(check(inside)).toEqual([]);
		expect(check("## B\n|720p |16:9 |1248×704 |\n## A\n1280*720 ：16:9。\n## C\n")).toEqual([
			"quote not found: |720p |16:9 |1248×704 |; reviewed for frames: fixture",
		]);
		expect(check("|720p |16:9 |1248×704 | 1280*720 ：16:9。")).toEqual([
			"section not found: ## A; reviewed for frames: fixture",
		]);
		expect(check(inside.replace("1248×704", "1280×720"))[0]).toStartWith("quote not found");
	});
	describe("a quoted vendor page is read in full: an added, removed or changed frame is drift", () => {
		// `whole: false` reads the quotes and lists alone, for a fixture that omits the watched sections.
		const findings = (url: string, text: string, whole = true) => {
			const found = pages.find((entry) => entry.url === url);
			if (!found?.quoted) throw new Error(`no quoted page ${url}`);
			const page = whole ? found : { ...found, quoted: { ...found.quoted, sections: [] } };
			return drift({ ...committedBaseline(), pages: [page] }, (path) =>
				path === mirrorPath(url) ? text : undefined,
			)
				.findings.filter((finding) => finding.subject === url)
				.map(({ detail }) => detail?.split("; reviewed for")[0]);
		};
		test("Alibaba Cloud: the sentence tying wan2.6-t2v to the tiers and both tiers' frame lists", () => {
			const url =
				"https://www.alibabacloud.com/help/en/model-studio/legacy-wan-text-to-video-api-reference";
			const tie =
				"wan2.6-t2v : Default value is 1920*1080 (1080P). Available resolutions: all resolutions corresponding to 720P and 1080P.";
			const tieMarkup =
				"<p><code>wan2.6-t2v</code> : Default value is <code>1920*1080</code> (1080P). Available resolutions: all resolutions corresponding to 720P and 1080P.</p>";
			const page = [
				"<p>Example value: wan2.6-t2v.</p><p>size <code>string</code> (Optional)</p>",
				tieMarkup,
				"<p>wan2.5-t2v-preview : Default value is 1920*1080 (1080P).</p>",
				"<p>480P tier: The available video resolutions and their corresponding video aspect ratios are:</p><ul><li>832*480 ：16:9。</li><li>480*832 ：9:16。</li><li>624*624 ：1:1。</li></ul>",
				"<p>720P tier: The available video resolutions and their corresponding video aspect ratios are:</p><ul><li><code>1280*720</code>: 16:9.</li><li>720*1280 : 9:16.</li><li>960*960 : 1:1.</li><li>1088*832 : 4:3.</li><li>832*1088 : 3:4.</li></ul>",
				"<p>1080P tier: The available video resolutions and their corresponding video aspect ratios are:</p><ul><li>1920*1080 : 16:9.</li><li>1080*1920 : 9:16.</li><li>1440*1440 : 1:1.</li><li>1632*1248 : 4:3.</li><li>1248*1632 : 3:4.</li></ul>",
				"<p>duration integer (Optional)</p><pre>size: 1280*720</pre>",
			].join("\n");
			expect(findings(url, page, false)).toEqual([]);
			const appended = page.replace(
				"1248*1632 : 3:4.</li>",
				"1248*1632 : 3:4.</li><li>2176*928 : 21:9.</li>",
			);
			expect(findings(url, appended, false)).toEqual(["1080P tier: added 2176*928"]);
			// A frame written with spaces around its separator is the same frame.
			const spaced = page.replace(
				"1248*1632 : 3:4.</li>",
				"1248*1632 : 3:4.</li><li>2176 * 928 : 21:9.</li><li>1440 x 1440 : 1:1.</li>",
			);
			expect(findings(url, spaced, false)).toEqual(["1080P tier: added 2176*928"]);
			expect(findings(url, page.replace("<li>960*960 : 1:1.</li>", ""), false)).toContainEqual(
				"720P tier: removed 960*960",
			);
			expect(
				findings(url, page.replace("<p><code>wan2.6-t2v</code> : Default", "<p>Default"), false),
			).toEqual([`quote not found: ${tie}`]);
			// A matching sentence under another parameter cannot stand in for the size parameter.
			expect(findings(url, page.replace(tieMarkup, "") + tieMarkup, false)).toEqual([
				`quote not found: ${tie}`,
			]);
			// Keeping the same sizes and swapping their ratio mapping is still drift.
			expect(findings(url, page.replace("832*1088 : 3:4.", "832*1088 : 4:3."), false)).toEqual([
				expect.stringContaining("quote not found: 720P tier:"),
			]);
		});
		test("Alibaba Cloud's Wan 3.0 guide: the model names, each frame mode's adaptive sentence and the reference-mode ratio", () => {
			const url = "https://www.alibabacloud.com/help/en/model-studio/wan3-video-generation-guide";
			const page = [
				"<p><code>wan3.0-video</code> / <code>wan3.0-video-prime</code> are All-in-One models that cover all of the following task types without switching model names.</p>",
				"<table><tr><td>First frame to video</td><td>Set <code>type</code> to <code>first_frame</code></td><td>It is recommended to set <code>ratio</code> to <code>adaptive</code>; the model automatically matches the aspect ratio of the first frame</td></tr>",
				"<tr><td>First and last frames to video</td><td>Set <code>type</code> to <code>first_frame</code> and <code>last_frame</code></td><td>It is recommended to set <code>ratio</code> to <code>adaptive</code>; the model automatically matches the aspect ratio of the first frame</td></tr></table>",
				"<p><b>Parameter settings</b>: <code>ratio</code> is recommended to be set to <code>adaptive</code> (adaptive to the reference assets), and <code>duration</code> to 2~30 s or -1.</p>",
				"<h3>Output video</h3><ul><li><b>Resolution</b>: 480P, 720P, 1080P (default).</li><li><b>Aspect ratio</b>: 16:9, 4:3, 1:1, 3:4, 9:16, adaptive (default, adapts to the input media).</li></ul>",
			].join("\n");
			expect(findings(url, page, false)).toEqual([]);
			const changed = page.replace(
				"the model automatically matches the aspect ratio of the first frame</td></tr></table>",
				"the model picks a ratio</td></tr></table>",
			);
			expect(findings(url, changed, false)).toEqual([
				"quote not found: First and last frames to video Set type to first_frame and last_frame It is recommended to set ratio to adaptive ; the model automatically matches the aspect ratio of the first frame",
			]);
		});
		/** A section's text as drift reads it: markup as spaces, whitespace runs as one space. */
		const plainSection = (html: string, { from, to }: { from: string; to: string }) => {
			const body = html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
			const start = body.indexOf(from);
			const end = body.indexOf(to, start + from.length);
			return body.slice(start, end < 0 ? undefined : end).trim();
		};
		const guideUrl =
			"https://www.alibabacloud.com/help/en/model-studio/wan3-video-generation-guide";
		const apiUrl =
			"https://www.alibabacloud.com/help/en/model-studio/wan3-video-generation-api-reference";
		const sectionsOf = (url: string) =>
			pages.find((page) => page.url === url)?.quoted?.sections ?? [];
		test("Alibaba Cloud's Wan 3.0 pages are watched whole in their mode sections, not only by quote", () => {
			// The guide's mode table and each mode's settings, where an adaptive-only or reference-mode
			// restriction would be written; the API reference's mode rules and ratio parameter.
			expect(sectionsOf(guideUrl).map(({ from, to }) => [from, to])).toEqual([
				["Model Capabilities", "Prompt Tips"],
				[
					"I2V (First Frame / First and Last Frames)",
					"Capability Input prompt Input first or last frame",
				],
				["All-Modality Reference-to-Video", "2. Reference file or web page"],
				["Input media", "Billing and rate limits"],
			]);
			expect(sectionsOf(apiUrl).map(({ from, to }) => [from, to])).toEqual([
				["Wan3.0 is an All-in-One", "Prerequisites"],
				["media array (Conditionally required)", "url string (Required)"],
				["resolution string (Optional)", "duration integer (Optional)"],
				["Reference-based Video Generation Pass in", "curl --location"],
				["video_url string The URL of the generated video.", "request_id string"],
			]);
			for (const { sha256 } of [...sectionsOf(guideUrl), ...sectionsOf(apiUrl)])
				expect(sha256).toMatch(/^[0-9a-f]{64}$/);
		});
		test("an added restriction anywhere in Wan 3.0's reference-image subsection is drift; a new trace ID, example prompt or SDK version is not", () => {
			const watched = sectionsOf(guideUrl).find(
				({ from }) => from === "All-Modality Reference-to-Video",
			);
			if (!watched) throw new Error("the reference-mode section is not watched");
			const intro = [
				"<h3>All-Modality Reference-to-Video</h3>",
				"<p>You can input up to 20 reference assets.</p>",
				"<p><b>Parameter settings</b>: <code>ratio</code> is recommended to be set to <code>adaptive</code> (adaptive to the reference assets), and <code>duration</code> to 2~30 s or -1.</p>",
				"<h5>1. Reference image/video/audio</h5>",
			];
			const sdkNote = (sdk: string, version: string) =>
				`<div class="note note-important"><p><strong>Important</strong>Update the DashScope ${sdk} SDK to <strong>${version}</strong> or later before running the following code. For update instructions, see <a href="#">Install the SDK</a>.</p></div>`;
			// The examples table, then the SDK tabs: a minimum-version note and a code sample each,
			// whose prompts and versions are not settings.
			const examples = (prompt: string, { python = "2.0.1", java = "2.22.31" } = {}) => [
				"<table><tr><th>Capability</th><th>Input prompt</th><th>Input reference assets</th><th>Output video</th></tr>",
				`<tr><td>Reference image</td><td>${prompt}</td><td></td><td></td></tr></table>`,
				`<section><h4>Python SDK</h4>${sdkNote("Python", python)}`,
				`<pre data-tag="codeblock"><code>prompt='${prompt}', ratio="adaptive"</code></pre></section>`,
				`<section><h4>Java SDK</h4>${sdkNote("Java", java)}`,
				`<pre data-tag="codeblock"><code>.prompt("${prompt}")</code></pre></section>`,
			];
			const subsection = examples("视频1抱着图3");
			const page = (trace: string, lines = [...intro, ...subsection]) =>
				`<html traceid="${trace}"><body><p>Before.</p>\n${lines.join("\n")}\n<h5>2. Reference file or web page</h5><table><tr><td>Prompt</td></tr></table></body></html>`;
			// The section retains table boundaries, excluding example prompts, code and SDK notes: markup as
			// spaces, whitespace runs as one space, trimmed.
			const text =
				"All-Modality Reference-to-Video You can input up to 20 reference assets. Parameter settings : ratio is recommended to be set to adaptive (adaptive to the reference assets), and duration to 2~30 s or -1. 1. Reference image/video/audio | Capability | Input prompt | Input reference assets | Output video | | Reference image | Example prompt | | | Python SDK Java SDK";
			const quoted = {
				quotes: [],
				sections: [{ ...watched, sha256: createHash("sha256").update(text).digest("hex") }],
			};
			const trace = "2b6db2b217967466378134495e";
			expect(quoteProblems(page(trace), quoted)).toEqual([]);
			expect(quoteProblems(page("2b6db29617967466533458701e"), quoted)).toEqual([]);
			// The re-read of 2026-12-10 translated the example prompt into English, in the table and
			// in the code: not drift. Nor is a raised minimum SDK version.
			const translated = [...intro, ...examples("Video 1 holds Image 3")];
			expect(quoteProblems(page(trace, translated), quoted)).toEqual([]);
			const bumped = [...intro, ...examples("视频1抱着图3", { python: "2.1", java: "2.23.0" })];
			expect(quoteProblems(page(trace, bumped), quoted)).toEqual([]);
			const styled = page(trace).replace("<td>视频1抱着图3", '<td class="[&>p]:m-0">视频1抱着图3');
			expect(quoteProblems(styled, quoted)).toEqual([]);
			const changed = ["section changed: All-Modality Reference-to-Video"];
			expect(
				quoteProblems(
					page(trace).replace("<td>视频1抱着图3", '<td colspan="2">视频1抱着图3'),
					quoted,
				),
			).toEqual(changed);
			expect(
				quoteProblems(
					page(trace).replace(
						"</table>",
						'<tr><td colspan="4">Image references support only adaptive.</td></tr></table>',
					),
					quoted,
				),
			).toEqual(changed);
			const restriction =
				"<p>In reference mode, <code>ratio</code> supports only <code>adaptive</code>.</p>";
			// A restriction written under the reference-image heading, before or after the examples,
			// as a sentence, as a table of its own or as an Important note in an SDK tab, still falls
			// inside the watched text.
			const restrictionTable =
				"<table><tr><th>Parameter</th><th>Restriction</th></tr><tr><td>ratio</td><td>Image references support only adaptive</td></tr></table>";
			const restrictionNote =
				'<div class="note note-important"><p><strong>Important</strong>Image references support only the adaptive ratio.</p></div>';
			for (const restricted of [
				[...intro, restriction, ...subsection],
				[...intro, ...subsection, restriction],
				[...intro, restrictionTable, ...subsection],
				[...intro, "<pre>Image references support only adaptive.</pre>", ...subsection],
				[...intro, ...subsection, restrictionTable],
				[...intro, ...subsection.slice(0, 3), restrictionNote, ...subsection.slice(3)],
			])
				expect(quoteProblems(page(trace, restricted), quoted)).toEqual(changed);
			expect(quoteProblems(page(trace, [...intro, ...subsection].slice(1)), quoted)).toEqual([
				"section not found: All-Modality Reference-to-Video",
			]);
		});
		test("BytePlus: every Seedance-1.0-pro 720p and 1080p row under its heading", () => {
			const url = "https://docs.byteplus.com/docs/en/modelark/model-pricing.md";
			const rows = (tier: string, frames: string[]) =>
				frames.flatMap((frame, at) =>
					[5, 10].map(
						(seconds) =>
							`|${at === 0 && seconds === 5 ? `${tier} ` : ""}|${["16:9", "4:3", "1:1", "21:9"][at]} |${frame} |<br>24<br> |<br>${seconds}<br> |`,
					),
				);
			const table = [
				...rows("480p", ["864×480", "736×544", "640×640", "960×416"]),
				...rows("720p", ["1248×704", "1120×832", "960×960", "1504×640"]),
				...rows("1080p", ["1920×1088", "1664×1248", "1440×1440", "2176×928"]).map((row, i) => {
					const tokens = [244800, 489600, 243360, 486720, 243000, 486000, 236640, 473280];
					const prices = ["0.61", "1.22", "0.61", "1.22", "0.61", "1.22", "0.59", "1.18"];
					return `${row}<br>${tokens[i]}<br> |<br>$${prices[i]}<br> |`;
				}),
			].join("\n");
			// The fast model's rows repeat Seedance-1.0-pro's; only the heading's own section counts.
			const page = `#### Seedance\\-1.0\\-pro\n\nTo get more estimated prices,\n\n|Resolution |Ratio |Long side × short side (px) |\n${table}\n\n#### Seedance\\-1.0\\-pro\\-fast\n\n${table}\n`;
			expect(findings(url, page)).toEqual([]);
			expect(findings(url, page.replace("pro\n", "pro Fast\n"))).not.toEqual([]);
			// Removing either duration still leaves the same distinct sizes in this tier.
			for (const seconds of [5, 10]) {
				const row = table
					.split("\n")
					.find((line) => line.includes("2176×928") && line.includes(`<br>${seconds}<br>`));
				if (!row) throw Error("Missing Pro row");
				expect(findings(url, page.replace(row, ""))).toContainEqual(
					"section changed: #### Seedance\\-1.0\\-pro To get more estimated prices, › |1080p |",
				);
			}
			const appended = page.replace("|2176×928 |", "|2176×928 |\n||21:9 |2560×1088 |");
			expect(findings(url, appended)).toContainEqual("|1080p | added 2560×1088");
			const spaced = page.replace("|2176×928 |", "|2176×928 |\n||21:9 |2560 × 1088 |");
			expect(findings(url, spaced)).toContainEqual("|1080p | added 2560×1088");
			const removed = page.replaceAll(/\|\|1:1 \|960×960 \|[^|]*\|[^|]*\|(\n)?/g, "");
			expect(findings(url, removed)).toContainEqual("|720p | removed 960×960");
		});
		const guide = "https://docs.byteplus.com/en/docs/modelark/video-generation-tutorial";
		const api = "https://docs.byteplus.com/en/docs/modelark/create-video-generation-task-api";
		test("BytePlus' Seedance pages are watched whole in their mode and ratio sections, not only by quote", () => {
			// The guide's capability table, its resolution and ratio section and its reference-input
			// limits; the API reference's task-type, resolution and ratio parameters and its image roles.
			expect(sectionsOf(guide).map(({ from, to }) => [from, to])).toEqual([
				["## Model capabilities", "## Basic usage"],
				["#### Resolution and aspect ratio", "#### Video duration"],
				["### Omni reference input", "### Retention period"],
			]);
			expect(sectionsOf(api).map(({ from, to }) => [from, to])).toEqual([
				["**omni_reference_task_type", "**duration** `integer`"],
				["**role** `string` | Role", "Video `object`"],
			]);
		});
		test("an added restriction in a BytePlus ratio section is drift; a new log ID is not", () => {
			const watched = sectionsOf(guide).find(
				({ from }) => from === "#### Resolution and aspect ratio",
			);
			if (!watched) throw new Error("the ratio section is not watched");
			// BytePlus embeds its Markdown in a script payload beside a per-request log ID.
			const markdown = [
				"#### Resolution and aspect ratio",
				"* **resolution**: Specifies the output video resolution. Supported values: 480p, 720p, 1080p, and 4k.",
				"* **ratio**: Specifies the output video aspect ratio. Supported values: 16:9, 4:3, 1:1, 3:4, 9:16, 21:9, and adaptive.",
			];
			const page = (log: string, lines = markdown) =>
				`<script>window._ROUTER_DATA = {"logId":"${log}","content":"## Set video output specifications\\n\\n${lines.join("\\n\\n")}\\n\\n#### Video duration\\n"}</script>`;
			const text = plainSection(page("202612101701102CC96903A54E6DB7C368"), watched);
			const quoted = {
				quotes: [],
				sections: [{ ...watched, sha256: createHash("sha256").update(text).digest("hex") }],
			};
			expect(quoteProblems(page("202612101701102CC96903A54E6DB7C368"), quoted)).toEqual([]);
			expect(quoteProblems(page("20261210170111A21C95C39802E1C32258"), quoted)).toEqual([]);
			// Every quote still stands, but reference mode is limited beside them.
			const restricted = [
				...markdown,
				"> Omni reference-to-video supports only 480p and `adaptive`.",
			];
			expect(quoteProblems(page("202612101701102CC96903A54E6DB7C368", restricted), quoted)).toEqual(
				["section changed: #### Resolution and aspect ratio"],
			);
			// Against the committed pages, the same restriction is a finding.
			expect(findings(guide, page("202612101701102CC96903A54E6DB7C368", restricted))).toContain(
				"section changed: #### Resolution and aspect ratio",
			);
			expect(findings(api, page("202612101701102CC96903A54E6DB7C368", restricted))).toContain(
				"section not found: **omni_reference_task_type",
			);
		});
	});
	test("the vendor hosts are accepted, on plain paths only", () => {
		expect(mirrorPath("https://dev.runwayml.com/learn/kling-o3-api.md")).toBe(
			"pages/dev.runwayml.com/learn/kling-o3-api.md",
		);
		expect(mirrorPath("https://kie.ai/kling/v2-1")).toBe("pages/kie.ai/kling/v2-1");
		expect(mirrorPath("https://docs.leonardo.ai/v1.0/docs/hailuo-23.md")).toBe(
			"pages/docs.leonardo.ai/v1.0/docs/hailuo-23.md",
		);
		expect(mirrorPath("https://kling.ai/document-api/api/video/2-6/text-to-video.md")).toBe(
			"pages/kling.ai/document-api/api/video/2-6/text-to-video.md",
		);
		for (const url of [
			"https://docs.byteplus.com/docs/en/modelark/model-pricing.md#seedance-1-0-pro-price-examples",
			"https://kie.ai/kling/v2-2",
			"https://docs.leonardo.ai/v1.0/docs/hailuo-23-fast.md",
			"https://dev.runwayml.com/learn/kling-o3.md",
			"https://www.kling.ai/document-api/api/video/2-6/text-to-video.md",
			"https://docs.dev.runwayml.com/api.md?x=1",
			"https://docs.dev.runwayml.com/api.md?",
			"https://docs.dev.runwayml.com/api.md#",
			"https://docs.dev.runwayml.com/api.md?#",
		])
			expect(() => mirrorPath(url)).toThrow("Refusing unsafe page URL");
	});
});

describe("drift watches Nano Banana 3's model pages, which carry its 8K sizes and disputed 4K and 8K rates", () => {
	const pages = committedBaseline().pages;
	const watched = (url: string) => pages.filter((page) => page.url === url);
	const url = "https://poyo.ai/models/nano-banana-3";
	const sizes = "Up to 8192×8192 pixels at 1:1 and 10880×6120 at 16:9";
	const rates =
		"1K: 4 credits ($0.02) · 2K: 6 credits ($0.03) · 4K: 9 credits ($0.045) · 8K: 18 credits ($0.09)";
	const comparison = "Nano Banana 3 API vs Nano Banana 2.1, Nano Banana Pro";
	const header = "| Feature | Nano Banana 3 | Nano Banana 2.1 | Nano Banana Pro |";
	const priceRow =
		"| Price on PoYo | 1K: 4 credits ($0.02) · 2K: 6 credits ($0.03) · 4K: 9 credits ($0.045) · 8K: 18 credits ($0.09) | 1K: 4 credits ($0.02) · 2K: 6 credits ($0.03) · 4K: 9 credits ($0.045) | Standard: 8 credits ($0.04, 1K/2K) · 14 credits ($0.07, 4K); Official: 18 / 35 credits |";

	test("the rendered page is watched by the sections that read its 8K sizes, its column and its rates", () => {
		// Each site deploy rewrites its build hashes, so it is watched by text, not by digest.
		expect(watched(url)).toEqual([
			{
				kind: "rest",
				url,
				sha256: undefined,
				quoted: {
					visibleHtml: true,
					quotes: [],
					sections: [
						{
							within: { from: "Four resolution tiers:", to: "JPEG for 8K" },
							from: "Up to ",
							to: " PNG or JPEG",
							sha256: createHash("sha256").update(sizes).digest("hex"),
						},
						{
							tableCells: true,
							from: comparison,
							to: "All three models are live on PoYo",
							sha256: "8268de25e59936bdb7f9d365ebb3ee4926fe980da0b038bb19cd47182ed4239b",
						},
					],
				},
				note: "watched: nano-banana-3 8K sizes and 4K and 8K rates",
			},
		]);
		// Its llms.txt states "4K: 9 credits" and "8K: 18 credits", and its Output Schema is checked
		// as an image page's on every run.
		expect(watched("https://poyo.ai/models/nano-banana-3/llms.txt")).toEqual([
			{
				kind: "poyo-model",
				url: "https://poyo.ai/models/nano-banana-3/llms.txt",
				sha256: "9d23bc0ae442d814b20635b681211765fd5b68a1d6c90d1706dce923d21e06f1",
				verdict: { problems: [], edits: [], media: "image" },
				note: "watched: nano-banana-3 4K and 8K rates",
			},
		]);
	});
	// A rendered page shaped like the live one: its build ID and asset hashes in markup and a
	// script payload, the feature bullets, then the comparison table's price row, whose next cell
	// is Nano Banana 2.1's.
	const render = (build: string) =>
		[
			`<html><head><script src="/_next/static/chunks/main-${build}.js"></script></head><body>`,
			"<h3>8K &amp; 4K High-Resolution Output</h3><ul>",
			"<li>Four resolution tiers: 1K, 2K, 4K, and 8K</li>",
			`<li><span>Up to</span> ${sizes.slice("Up to ".length)}</li>`,
			"<li>PNG or JPEG for 1K–4K, and JPEG for 8K</li></ul>",
			`<h2>${comparison}</h2>`,
			"<table><tr><th>Feature</th><th>Nano Banana 3</th><th>Nano Banana 2.1</th><th>Nano Banana Pro</th></tr>",
			"<tr><td>Best For</td><td>8K visuals</td><td>Fast</td><td>Text</td></tr>",
			"<tr><td>Price on PoYo</td>",
			`<td>${rates}</td>`,
			"<td>1K: 4 credits ($0.02) · 2K: 6 credits ($0.03) · 4K: 9 credits ($0.045)</td>",
			"<td>Standard: 8 credits ($0.04, 1K/2K) · 14 credits ($0.07, 4K); Official: 18 / 35 credits</td></tr></table>",
			"<p>All three models are live on PoYo.</p>",
			`<script>self.__next_f.push([1,"buildId:${build}"])</script></body></html>`,
		].join("\n");
	// The authored fixture has one feature row before prices. Use its expected text with the
	// production section boundaries; the live-source check verifies the provider's pinned digest.
	const quoted = watched(url)[0].quoted;
	if (!quoted?.sections) throw new Error("Missing model comparison watch");
	const fixtureTable = [
		comparison,
		header,
		"| Best For | 8K visuals | Fast | Text |",
		priceRow,
	].join(" ");
	const sections = quoted.sections.map((section) =>
		section.from === comparison
			? { ...section, sha256: createHash("sha256").update(fixtureTable).digest("hex") }
			: section,
	);
	const findings = (text: string) => quoteProblems(text, { ...quoted, sections });
	test("a deploy that changes only build hashes is not drift", () => {
		expect(render("8ca14d37")).not.toBe(render("ffcd0e33"));
		expect(findings(render("8ca14d37"))).toEqual([]);
		expect(findings(render("ffcd0e33"))).toEqual([]);
	});
	test("a renamed price row or a moved price-cell boundary is drift", () => {
		const page = render("ffcd0e33");
		expect(findings(page.replace(">Price on PoYo<", ">Previous Price on PoYo<"))).toHaveLength(1);
		expect(
			findings(
				page
					.replace(`${rates}</td>`, `${rates} `)
					.replace(
						"<td>1K: 4 credits ($0.02) · 2K: 6 credits ($0.03) · 4K: 9 credits ($0.045)</td>",
						"1K: 4 credits ($0.02) · 2K: 6 credits ($0.03) · 4K: 9 credits ($0.045)</td>",
					),
			),
		).toHaveLength(1);
	});
	test("a span from the preceding row that shifts the price column is drift", () => {
		const page = render("ffcd0e33").replace("<td>8K visuals", '<td rowspan="2">8K visuals');
		expect(findings(page)).toHaveLength(1);
	});
	test("new rates before the former prices are drift", () => {
		const page = render("ffcd0e33").replace(
			`<td>${rates}`,
			`<td>4K: 10 credits. Previous rates: ${rates}`,
		);
		expect(findings(page)).toHaveLength(1);
	});
	test("a changed number in either fact is drift", () => {
		const page = render("ffcd0e33");
		expect(findings(page.replace("10880×6120", "10880×6144"))).toEqual([
			"section changed: Four resolution tiers: › Up to ",
		]);
		expect(findings(page.replace("8K: 18 credits", "8K: 30 credits"))).toEqual([
			`section changed: ${comparison}`,
		]);
		expect(
			findings(page.replace("4K: 9 credits ($0.045) · 8K", "4K: 10 credits ($0.05) · 8K")),
		).toEqual([`section changed: ${comparison}`]);
	});
	test("a swapped column header is drift, even where the first price cell stands", () => {
		const page = render("ffcd0e33");
		expect(
			findings(
				page.replace(
					"<th>Nano Banana 3</th><th>Nano Banana 2.1</th>",
					"<th>Nano Banana 2.1</th><th>Nano Banana 3</th>",
				),
			),
		).toEqual([`section changed: ${comparison}`]);
		expect(
			findings(
				page.replace(
					"<th>Nano Banana 2.1</th><th>Nano Banana Pro</th>",
					"<th>Nano Banana 3 Pro</th><th>Nano Banana Pro</th>",
				),
			),
		).toEqual([`section changed: ${comparison}`]);
	});
	test("a missing section is not found", () => {
		const page = render("ffcd0e33");
		expect(findings(page.replace("Four resolution tiers:", "Resolution tiers:"))).toEqual([
			"section not found: Four resolution tiers: › Up to ",
		]);
		expect(findings(page.replace("<td>Price on PoYo</td>", "<td>Pricing</td>"))).toEqual([
			`section changed: ${comparison}`,
		]);
	});
});

test.each([
	["minimax-hailuo", "d83b376f3b1ff59dcaae35422ab6579e7068d52963f96893a4d59dd214ad7733"],
	["minimax-hailuo-2.3", "75dc932f62542b63b5b37b99586f0925d3ef48e23040168940a7321ca12a6f8b"],
])("drift watches the independent %s generation guide", (slug, pin) => {
	const url = `https://docs.toapis.com/docs/en/api-reference/videos/${slug}/generation.md`;
	const watched = committedBaseline().pages.filter((page) => page.url === url);
	expect(watched.map((page) => page.sha256)).toEqual([pin]);
	const files = upstreamFiles();
	const baseline = fixtureBaseline(files);
	files[mirrorPath(url)] = "Changed metadata defaults.";
	expect(
		drift({ ...baseline, pages: [...baseline.pages, ...watched] }, reader(files)).findings,
	).toMatchObject([{ change: "changed", subject: url }]);
});
