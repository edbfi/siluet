// bun run catalog:drift: compares the pinned Poyo.ai sources with what is published now and fails
// with an evidence diff. It never changes the app: behaviour moves only through a reviewed re-pin.
//
//   bun run catalog:drift                     fetch the upstream head into a fresh temporary
//                                             directory and compare every recorded source
//   bun run catalog:drift --repin             fetch the pinned revision and check that projecting
//                                             it reproduces the committed projections byte for byte
//   ... --mirror <dir>                        compare a mirror fetched earlier, offline
//
// Every fetch is an anonymous public GET with a size limit, a timeout and no redirects, within an
// overall deadline, into a directory outside the repository. A page pinned as a redirect records
// its status and `Location` without following it. Fetched files are untrusted data:
// they are hashed and parsed as JSON or text, never executed. Nothing here calls a provider API
// or reads a credential.

import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import ledger from "../../docs/media-catalog.v1.json";
import { frameBounds } from "../../src/lib/server/providers/poyo/catalog/frames/bounds";
import { explicitRatios } from "../../src/lib/server/providers/poyo/catalog/frames/explicit-ratios";
import { inputFollowing } from "../../src/lib/server/providers/poyo/catalog/frames/input-following";
import { statedFrames } from "../../src/lib/server/providers/poyo/catalog/frames/stated-frames";
import { exampleContainerReviews } from "../../src/lib/server/providers/poyo/example-containers";
import { poyoLayerEvidence } from "../../src/lib/server/providers/poyo/layer-evidence";
import { measuredSaves } from "../../src/lib/server/providers/poyo/measured-saves";
import { retiredPoyoVideoPages } from "../../src/lib/server/providers/poyo/retired-video";
import { wanGuidanceMaker } from "../../src/lib/server/providers/poyo/wan-guidance";
import {
	seedancePricingGuide,
	videoUploadGuide,
} from "../../src/lib/server/providers/toapis/flash-edit";
import {
	assertKlingInventoryPins,
	type KlingModel,
	type KlingOperationEvidence,
	klingEvidenceSetProblems,
	klingGuideSources,
	klingOperationEvidence,
} from "../../src/lib/server/providers/toapis/kling-operation-evidence";
import videoInventory from "../../src/lib/server/providers/toapis/video-rows-inventory.json";
import { videoStatusGuide } from "../../src/lib/server/providers/toapis/video-status-guide";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import { toapisDescriptorPages } from "../../src/lib/shared/media-catalog/toapis/descriptors";
import { seedance25Page } from "../../src/lib/shared/media-catalog/toapis/seedance-2-5";
import { statusRoute } from "../../src/lib/shared/media-catalog/toapis/status-route";
import { firstFrameSourcePages } from "./first-frame-evidence";
import { type OutputMode, outputSchemaProblems } from "./output-schema";
import {
	indexedSpecs,
	inScope,
	openApiScope,
	projectCatalog,
	projectOpenApi,
	repin,
	sha256,
} from "./project";
import { seedanceHevcFramePage } from "./seedance-hevc-evidence";
import pageReviews from "./sources/page-reviews.json";
import sourceRecord from "./sources/sources.json";
import toapisPages from "./sources/toapis-pages.json";
import { textFrameEvidencePages } from "./text-frame-evidence";
import { videoMarkdownPublications } from "./video-markdown-publications";

const short = (digest: string) => `${digest.slice(0, 12)}…`;

/** A redirect a watched page answers with, pinned without following it. */
export type Redirect = { readonly status: number; readonly location: string };
/** One G11a inventory pin: a page digest, or a redirect. */
type InventoryPin = {
	readonly model: string;
	readonly source: string;
	readonly sha256?: string;
	readonly redirect?: Redirect;
};

type SourceRecord = typeof sourceRecord;
/** A page whose digest a reviewed state depends on. */
export type WatchedPage = {
	kind:
		| "rest"
		| "poyo-model"
		| "toapis-descriptor"
		| "toapis-model-list"
		| "toapis-catalog"
		| "toapis-index"
		| "toapis-guide"
		| "frame-source"
		| "evidence-source";
	url: string;
	/** The body's SHA-256; absent on a page watched by its quotes instead. */
	sha256?: string;
	/** Exact SHA-256 of a reviewed publication with an identical pinned Markdown body. */
	publishedSha256?: string;
	/** A page whose body does not reproduce: the words a record quotes must still stand on it. */
	quoted?: Quoted;
	note: string;
	/**
	 * A model page's recorded Output Schema problems per mode (G8b): drift reports only a problem
	 * that differs from them, so a held page or a recorded reference-mode problem stays quiet.
	 */
	verdict?: {
		problems: readonly string[];
		frames?: readonly string[];
		references?: readonly string[];
		/** An image page's edit verdict; its `problems` are then text-to-image's. */
		edits?: readonly string[];
		media?: "image";
		/** The sentences its review read by hand, which stay quiet while the page carries them. */
		reviewed?: readonly string[];
	};
	/** A ToAPIs descriptor's recorded status route: the lines that name it and that link it. */
	status?: { names: readonly number[]; links: readonly number[] };
	/** Kling operation verdicts bound to this guide's exact bytes. */
	klingEvidence?: { model: KlingModel; records: readonly KlingOperationEvidence[] };
	/**
	 * A page that answers with a redirect: its status and `Location`, never followed. The mirror
	 * records `redirectText`, and `sha256` is that text's digest.
	 */
	redirect?: Redirect;
};
/**
 * Quoted words on a page, read as text with markup tags as spaces and whitespace runs as one
 * space, and, with a section, only from its first marker to the next end marker.
 */
export type Quoted = {
	quotes: readonly string[];
	section?: { from: string; to: string };
	/** Lists the quotes give in full: the page's items between each pair must be the quotes' own. */
	lists?: readonly QuotedList[];
	/**
	 * Sections read whole: the page's text from each marker to its next end marker, trimmed, must
	 * hold the SHA-256 the review read, so a sentence added anywhere in it is drift.
	 */
	sections?: readonly QuotedSection[];
};
/**
 * A section of a quoted page read whole, from its marker to the next end marker. With `within`, a
 * marker that repeats on the page, such as one per model, is read only from `within.from` to the
 * next `within.to` after it, such as the next model's heading, or to the page's end, so a section
 * missing under its own heading is never read from another's. A table section retains row and
 * cell boundaries so a price moved into another model's column changes the digest.
 */
export type QuotedSection = {
	within?: { from: string; to: string };
	from: string;
	to: string;
	tableCells?: boolean;
	wanExamples?: boolean;
	sha256: string;
	/** Evidence anchored within this section, even if the same words appear elsewhere. */
	quotes?: readonly string[];
};
/**
 * One list of frames on a page, from its marker to the next end marker. A frame is read with or
 * without spaces around its `*`, `×` or `x` and reported with the list's own separator.
 */
export type QuotedList = { from: string; to: string; separator: "*" | "×" };
/** What a re-pin recorded: the source record, the committed projections and the watched pages. */
export type Baseline = {
	record: SourceRecord;
	catalog: string;
	openapi: string;
	pages: WatchedPage[];
};
export type Finding = {
	source: string;
	change: "added" | "removed" | "changed" | "unreadable" | "unprojectable";
	subject: string;
	detail?: string;
};
export type DriftResult = {
	head?: string;
	findings: Finding[];
	/** Changes that cannot affect eligibility: reported, never failing. */
	notices: Finding[];
	pinned: string;
	pages: number;
	specs: number;
};
/** Reads a mirror-relative path, or undefined when the file was not fetched. */
export type Mirror = (path: string) => string | undefined;

const pageSources: Record<WatchedPage["kind"], string> = {
	rest: "Poyo.ai REST page",
	"poyo-model": "Poyo.ai model page",
	"toapis-descriptor": "ToAPIs descriptor page",
	"toapis-model-list": "ToAPIs model list",
	"toapis-catalog": "ToAPIs public catalog",
	"toapis-index": "ToAPIs docs index",
	"toapis-guide": "ToAPIs model guide",
	"frame-source": "Frame source page",
	"evidence-source": "Evidence source page",
};

/** Exclude the two translated prompt cells, marked SDK code samples and exact SDK version notes. */
function withoutWanExamples(html: string) {
	return html
		.replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, (table) => {
			if (
				!plain(table)
					.trim()
					.startsWith("Capability Input prompt Input reference assets Output video ")
			)
				return table;
			return table.replace(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi, (row) => {
				const cells = [...row.matchAll(/<td\b[^>]*>[\s\S]*?<\/td>/gi)];
				if (
					cells.length !== 4 ||
					!["Reference image", "Reference image + video + audio"].includes(
						plain(cells[0][0]).trim(),
					)
				)
					return row;
				const prompt = cells[1];
				const placeholder = new HTMLRewriter()
					.on("td", {
						element(cell) {
							for (const [name] of Array.from(cell.attributes)) {
								if (name !== "rowspan" && name !== "colspan") cell.removeAttribute(name);
							}
							cell.setInnerContent("Example prompt");
						},
					})
					.transform(prompt[0]);
				return (
					row.slice(0, prompt.index) + placeholder + row.slice(prompt.index + prompt[0].length)
				);
			});
		})
		.replace(/<pre\b(?=[^>]*\sdata-tag=["']codeblock["'])[^>]*>[\s\S]*?<\/pre\s*>/gi, " ")
		.replace(/<p\b[^>]*>[\s\S]*?<\/p>/gi, (note) =>
			/^Important Update the DashScope (?:Python|Java) SDK to \d+(?:\.\d+)* or later before running the following code\. For update instructions, see Install the SDK ?\.$/.test(
				plain(note).trim(),
			)
				? " "
				: note,
		);
}

/** Delimit the cells and retain spans. Markup used to style a cell has no effect on its value. */
function tableText(html: string) {
	const marked = new HTMLRewriter()
		.on("th, td", {
			element(cell) {
				const spans = ["rowspan", "colspan"].flatMap((name) => {
					const span = cell.getAttribute(name);
					return span && span !== "1" ? [`${name}=${span}`] : [];
				});
				cell.before(` | ${spans.join(" ")} `);
			},
		})
		.on("tr", {
			element(row) {
				row.append(" | ");
			},
		})
		.transform(html);
	return plain(marked);
}
/**
 * How to read a frame source whose body does not reproduce. BytePlus' pricing page repeats the
 * Seedance 1.0 Pro rows under Seedance 1.0 Pro Fast, so they are read only under the 1.0 Pro
 * heading of its embedded Markdown. On both pages each tier's frames must be exactly those quoted,
 * so a frame appended to a list is drift as much as one removed or changed.
 */
const quotedPages: Readonly<Record<string, Pick<Quoted, "section" | "lists" | "sections">>> = {
	"https://docs.byteplus.com/en/docs/modelark/model-pricing": {
		section: { from: "#### Seedance\\\\-1.0\\\\-pro\\n", to: "####" },
		lists: [
			{ from: "|720p |", to: "|1080p |", separator: "×" },
			{ from: "|1080p |", to: "####", separator: "×" },
		],
	},
	"https://www.alibabacloud.com/help/en/model-studio/legacy-wan-text-to-video-api-reference": {
		section: { from: "size string (Optional)", to: "duration integer" },
		lists: [
			{ from: "720P tier:", to: "1080P tier:", separator: "*" },
			{ from: "1080P tier:", to: "duration integer", separator: "*" },
		],
		sections: [
			{
				from: "size string (Optional)",
				to: "duration integer",
				// Re-read 2026-12-11. English punctuation changed; all ten Wan 2.6 pairs and the
				// model's 720p and 1080p text-only scope agree with the prior reading.
				sha256: "fbd5604eafd3251c2ec96c685dd56fdc551176704de4b2aeda14333d826ed85e",
			},
		],
	},
	// Wan 3.0's mode table, its frame mode's settings, its reference mode's settings and whole
	// reference-image subsection and its output section on the guide, and its mode rules and ratio
	// parameter on the API reference, read 2026-12-10: a mode's added restriction is drift even
	// where every quote still stands. The frame mode's section ends at its examples table. The
	// reference subsection keeps the examples table except its two translated prompt cells. Its SDK and
	// curl samples and its SDK tabs' minimum-version notes are omitted, so a translated prompt, as on
	// 2026-12-10, or an SDK version bump is not drift; any other table or note in it still counts.
	// Row and cell boundaries keep additions inside the examples table visible.
	"https://www.alibabacloud.com/help/en/model-studio/wan3-video-generation-guide": {
		sections: [
			{
				from: "Model Capabilities",
				to: "Prompt Tips",
				sha256: wanGuidanceMaker.capabilities,
			},
			{
				from: "I2V (First Frame / First and Last Frames)",
				to: "Capability Input prompt Input first or last frame",
				sha256: "5b06daa69eb0f8f4d677a2791872dca037a1fedf12504f964fa2d553a918ad36",
			},
			{
				from: "All-Modality Reference-to-Video",
				to: "2. Reference file or web page",
				wanExamples: true,
				tableCells: true,
				sha256: wanGuidanceMaker.guidance,
			},
			{
				from: "Input media",
				to: "Billing and rate limits",
				sha256: wanGuidanceMaker.media,
			},
		],
	},
	// BytePlus' Seedance guide and API reference, read 2026-12-10 in their embedded Markdown, which no
	// per-request log ID enters: the capability table, the resolution and ratio section and the
	// reference-input limits on the guide, and the task-type, resolution and ratio parameters and the
	// image roles on the API reference. A restriction beside a quote, such as reference mode limited
	// to one tier, is drift even where every quote still stands.
	"https://docs.byteplus.com/en/docs/modelark/video-generation-tutorial": {
		sections: [
			{
				from: "# Model capabilities",
				to: "# Basic usage",
				// 2026-12-11 replaced ⬤ / ◯ / — with ◉ / ◐ / ◯. The table otherwise matches.
				sha256: "7af77a087e07d16d6154166bea18d5f213e1275caad7756c3247ad73bcec0c15",
			},
			{
				from: "### Resolution and aspect ratio",
				to: "### Video duration",
				sha256: "04cdd6528db43ef33b9d8dc599d90156c1986a33c026cb89ab17575350c1f8ae",
			},
			{
				from: "## Omni reference input",
				to: "## Retention period",
				sha256: "c0dd2ee971069168a40bb8589ec579b76c551d51442bce35b6f24edb140e09aa",
			},
		],
	},
	"https://docs.byteplus.com/en/docs/modelark/create-video-generation-task-api": {
		sections: [
			{
				from: "**omni_reference_task_type",
				to: "**duration** `integer`",
				sha256: "bd159082fa52894f4e3aab8bcd9c9876fd54ffc28c2aa543337563aecc2acf84",
			},
			{
				from: "**role** `string` | Role",
				to: "Video `object`",
				sha256: "b90bb414342c5aed175b22508d0e5f784fa8c36e5fa4bd09d5ae65dae7ce6ac5",
			},
		],
	},
	"https://www.alibabacloud.com/help/en/model-studio/wan3-video-generation-api-reference": {
		sections: [
			{
				from: "Wan3.0 is an All-in-One",
				to: "Prerequisites",
				sha256: wanGuidanceMaker.intent,
			},
			{
				from: "media array (Conditionally required)",
				to: "url string (Required)",
				sha256: wanGuidanceMaker.roles,
			},
			{
				from: "resolution string (Optional)",
				to: "duration integer (Optional)",
				sha256: wanGuidanceMaker.resolution,
			},
			{
				from: "Reference-based Video Generation Pass in",
				to: "curl --location",
				sha256: wanGuidanceMaker.example,
			},
			{
				// G8e: output H.264 MP4 and the maker’s usage.duration with reference video.
				from: "video_url string The URL of the generated video.",
				to: "request_id string",
				sha256: wanGuidanceMaker.result,
			},
		],
	},
};

/**
 * The vendor and Poyo.ai pages behind each frame bound, each stated frame with a digest and each
 * vendor quote on `auto` or a reference mode's ratio, one per URL without its fragment: at that
 * digest, or, where no source has one, by every quote.
 */
export function frameSourcePages(): WatchedPage[] {
	const pages = new Map<string, { sha256?: string; quotes: string[]; models: Set<string> }>();
	const sources = [
		...frameBounds.flatMap(({ model, sources }) => sources.map((source) => ({ model, source }))),
		// A vendor's words that `auto` follows the starting frame (decisions, "Vendor frame evidence").
		...inputFollowing.flatMap(({ model, autoSources = [] }) =>
			autoSources.map((source) => ({ model, source })),
		),
		// A vendor's words that tie a reference mode's ratio to its output.
		...explicitRatios.flatMap(({ model, source }) =>
			source.kind === "vendor" ? source.sources.map((page) => ({ model, source: page })) : [],
		),
		...statedFrames.flatMap(({ models, sources }) =>
			sources.flatMap((source) =>
				"url" in source && source.sha256 ? models.map((model) => ({ model, source })) : [],
			),
		),
	];
	for (const { model, source } of sources) {
		const url = source.url.split("#")[0];
		const page = pages.get(url) ?? { quotes: [], models: new Set<string>() };
		if (source.sha256 !== undefined) {
			if (page.sha256 !== undefined && page.sha256 !== source.sha256)
				throw new Error(`Frame sources record ${url} at two digests.`);
			page.sha256 = source.sha256;
		} else page.quotes.push(...source.quote.split("\n"));
		page.models.add(model);
		pages.set(url, page);
	}
	return [...pages].map(([url, { sha256, quotes, models }]): WatchedPage => {
		const note = `frames: ${[...models].join(", ")}`;
		if (sha256 !== undefined) return { kind: "frame-source", url, sha256, note };
		return {
			kind: "frame-source",
			url,
			note,
			quoted: { quotes: [...new Set(quotes)], ...quotedPages[url] },
		};
	});
}

/**
 * Text with style rules and markup tags as spaces and whitespace runs as one space, so a page's
 * restyling, such as a renamed CSS class, never changes its text.
 */
const plain = (text: string) =>
	text
		.replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, " ")
		.replace(/<[^>]*>/g, " ")
		.replace(/\s+/g, " ");

/** The text from a marker to the next end marker, or to the end; undefined without the marker. */
function between(text: string, { from, to }: { from: string; to: string }) {
	const start = text.indexOf(from);
	if (start < 0) return undefined;
	const end = text.indexOf(to, start + from.length);
	return text.slice(start, end < 0 ? undefined : end);
}

/** A list's distinct frames, written with its separator and sorted. */
const listItems = (text: string, separator: QuotedList["separator"]) =>
	[
		...new Set(
			[...text.matchAll(/(\d+)\s*[*×x]\s*(\d+)/g)].map(([, w, h]) => `${w}${separator}${h}`),
		),
	].sort();

/**
 * The quotes a page no longer carries, its missing section or list, each item a list adds or drops
 * against the quotes, and each section read whole whose text changed, as finding details. Markup,
 * such as a per-request trace ID in an attribute, is not text, so it never changes a section.
 */
export function quoteProblems(
	text: string,
	{ quotes, section, lists = [], sections = [] }: Quoted,
) {
	let body = plain(text);
	const whole = sections.flatMap(
		({ within, from, to, tableCells, wanExamples, quotes = [], sha256: recorded }) => {
			const read = tableCells ? tableText(wanExamples ? withoutWanExamples(text) : text) : body;
			const scope = within === undefined ? read : between(read, within);
			const part = scope === undefined ? undefined : between(scope, { from, to });
			const name = within === undefined ? from : `${within.from} › ${from}`;
			if (part === undefined) return [`section not found: ${name}`];
			return [
				...(sha256(part.trim()) === recorded ? [] : [`section changed: ${name}`]),
				...quotes
					.filter((quote) => !part.includes(quote))
					.map((quote) => `quote not found in ${name}: ${quote}`),
			];
		},
	);
	if (section) {
		const part = between(body, section);
		if (part === undefined) return [`section not found: ${section.from}`, ...whole];
		body = part;
	}
	const problems = quotes
		.filter((quote) => !body.includes(quote))
		.map((quote) => `quote not found: ${quote}`);
	problems.push(...whole);
	const quoted = plain(quotes.join(" "));
	for (const list of lists) {
		const page = between(body, list);
		if (page === undefined) {
			problems.push(`list not found: ${list.from}`);
			continue;
		}
		const want = listItems(between(quoted, list) ?? "", list.separator);
		const have = listItems(page, list.separator);
		for (const item of have.filter((entry) => !want.includes(entry)))
			problems.push(`${list.from} added ${item}`);
		for (const item of want.filter((entry) => !have.includes(entry)))
			problems.push(`${list.from} removed ${item}`);
	}
	return problems;
}

/** The baseline the repository records today. */
export function committedBaseline(): Baseline {
	assertKlingInventoryPins();
	const read = (file: string) =>
		readFileSync(new URL(`./sources/${file}`, import.meta.url), "utf8");
	const rest = pageReviews.pages.map(
		(page): WatchedPage => ({
			// A site model page carries a text-to-video row's one-output evidence (G7). Another
			// poyo.ai page is watched by its digest, or, where a deploy rewrites its markup, such as
			// a rendered model page, by the sections its review read whole.
			kind: /^https:\/\/poyo\.ai\/models\/[a-z0-9][a-z0-9-]*\/llms\.txt$/.test(page.url)
				? "poyo-model"
				: "rest",
			url: page.url,
			sha256: page.sha256,
			...("sections" in page &&
				page.sections && { quoted: { quotes: [], sections: page.sections } }),
			...("outputSchema" in page &&
				page.outputSchema && {
					verdict: {
						problems: page.outputSchema.problems,
						...("frames" in page.outputSchema && { frames: page.outputSchema.frames }),
						...("references" in page.outputSchema && {
							references: page.outputSchema.references,
						}),
						...("edits" in page.outputSchema && { edits: page.outputSchema.edits }),
						...("media" in page.outputSchema && { media: page.outputSchema.media as "image" }),
						...("reviewed" in page.outputSchema && {
							reviewed: Object.keys(page.outputSchema.reviewed ?? {}),
						}),
					},
				}),
			note: [
				// A page read only for one-output evidence has no question-10 fields.
				...(Object.keys(page.silent).length
					? [
							`question 10: ${Object.entries(page.silent)
								.flatMap(([model, fields]) =>
									(fields as string[]).map((field) => `${model} ${field}`),
								)
								.join(", ")}`,
						]
					: []),
				...("outputs" in page && page.outputs
					? [
							`one output: ${Object.entries(
								page.outputs as unknown as Readonly<
									Record<string, Readonly<Record<string, string>>>
								>,
							)
								.flatMap(([model, operations]) =>
									Object.entries(operations).map(
										([operation, quote]) =>
											`${model} ${operation} ${quote === "silent" ? "silent" : JSON.stringify(quote)}`,
									),
								)
								.join(", ")}`,
						]
					: []),
				// A page whose text types a reviewed rule's checks.
				...("constraints" in page && page.constraints
					? [
							`rule constraints: ${Object.entries(page.constraints)
								.flatMap(([model, fields]) =>
									Object.keys(fields).map((field) => `${model} ${field}`),
								)
								.join(", ")}`,
						]
					: []),
				// A docs page's words a reviewed override quotes.
				...("overrides" in page && page.overrides
					? [
							`overrides: ${Object.entries(page.overrides)
								.flatMap(([model, fields]) =>
									Object.keys(fields).map((field) => `${model} ${field}`),
								)
								.join(", ")}`,
						]
					: []),
				// A page's words that a frame mode follows its starting frame (G8).
				...("following" in page && page.following
					? [`following: ${Object.keys(page.following).join(", ")}`]
					: []),
				// A page's words a video reference note quotes (G8b).
				...("references" in page && page.references
					? [
							`references: ${Object.entries(page.references)
								.flatMap(([model, wires]) => Object.keys(wires).map((wire) => `${model} ${wire}`))
								.join(", ")}`,
						]
					: []),
				// A held page's example, which names no file (G8b).
				...("examples" in page && page.examples
					? [
							`held example: ${Object.entries(page.examples)
								.flatMap(([model, operations]) =>
									Object.entries(operations).map(
										([operation, container]) => `${model} ${operation} ${container}`,
									),
								)
								.join(", ")}`,
						]
					: []),
				// A page's frame-mode example that binds an explicit ratio to the mode (G8).
				...("ratios" in page && page.ratios
					? [
							`ratios: ${Object.entries(page.ratios)
								.flatMap(([model, operations]) =>
									Object.keys(operations).map((operation) => `${model} ${operation}`),
								)
								.join(", ")}`,
						]
					: []),
				// A docs page's sentence on what a second-role input does, which a role note quotes (G6b).
				...("roles" in page && page.roles
					? [
							`roles: ${Object.entries(page.roles)
								.flatMap(([model, wires]) => Object.keys(wires).map((wire) => `${model} ${wire}`))
								.join(", ")}`,
						]
					: []),
				// What a page is watched for when no rule or note quotes it.
				...("watched" in page && page.watched ? [`watched: ${page.watched}`] : []),
				// A docs page's side of a combination Poyo.ai's sources dispute (question 8).
				...("disputed" in page && page.disputed
					? [
							`disputed: ${Object.entries(page.disputed)
								.flatMap(([model, fields]) =>
									Object.keys(fields).map((field) => `${model} ${field}`),
								)
								.join(", ")}`,
						]
					: []),
			].join("; "),
		}),
	);
	// The ledger's ToAPIs model list and public catalog and the docs index, as Markdown, at their
	// recorded digests, then each descriptor's page at the digest it binds.
	const {
		sources: { keyList, snapshot, upload, imageStatus },
		lifecycleMarkdownPins,
	} = ledger.providers.toapis;
	const { modelList, catalog, index, llms, museImage } = toapisPages.pages;
	const toapis: WatchedPage[] = [
		{ ...modelList, kind: "toapis-model-list", url: `${keyList}.md` },
		{ ...catalog, kind: "toapis-catalog", url: `${snapshot}.md` },
		{ ...index, kind: "toapis-index" },
		{ ...llms, kind: "toapis-index" },
		{
			...museImage,
			kind: "toapis-guide",
			url: `${ledger.providers.toapis.sources["muse-image"]}.md`,
		},
		{
			kind: "toapis-guide",
			url: `${upload}.md`,
			sha256: lifecycleMarkdownPins.upload,
			note: "Qwen local WebP multipart upload and receipt",
		},
		{
			kind: "toapis-guide",
			url: `${imageStatus}.md`,
			sha256: lifecycleMarkdownPins.imageStatus,
			note: "Shared image task states, results, expiry, billing and polling",
		},
		{
			kind: "toapis-guide",
			url: "https://docs.toapis.com/docs/en/api-reference/videos/seedance-2/generation.md",
			sha256: "8159090d1eb1c2edf73506cc587f07d01f020eb92e625ab928a6c98d8b916950",
			note: "standard Mini model, input and 4-15 second output contract",
		},
		{
			kind: "toapis-guide",
			url: videoStatusGuide.url,
			sha256: videoStatusGuide.sha256,
			note: "video task envelope, status and result URLs, and the count notes' one-output reading",
		},
		{
			kind: "toapis-guide",
			url: seedancePricingGuide.url,
			sha256: seedancePricingGuide.sha256,
			note: "G11d Flash edit preauthorization and actual token settlement",
		},
		{
			kind: "toapis-guide",
			url: videoUploadGuide.url,
			sha256: videoUploadGuide.sha256,
			note: "G11d Flash measured edit source upload and receipt",
		},
		{
			kind: "toapis-guide",
			...klingGuideSources["kling-v2-6"],
			note: "Kling v2.6 operation evidence",
			klingEvidence: {
				model: "kling-v2-6",
				records: klingOperationEvidence.filter(({ key }) => key.model === "kling-v2-6"),
			},
		},
		{
			kind: "toapis-guide",
			...klingGuideSources["kling-v3"],
			note: "Kling v3 operation evidence",
			klingEvidence: {
				model: "kling-v3",
				records: klingOperationEvidence.filter(({ key }) => key.model === "kling-v3"),
			},
		},
		{
			kind: "toapis-descriptor",
			url: `${seedance25Page.url}.md`,
			sha256: seedance25Page.markdownSha256,
			note: `descriptor: ${seedance25Page.model} (${seedance25Page.accessed})`,
		},
		...toapisDescriptorPages.map(
			(page): WatchedPage => ({
				kind: "toapis-descriptor",
				url: `${page.url}.md`,
				sha256: page.markdownSha256,
				note: `descriptor: ${page.models.join(", ")}`,
				...(page.status && {
					status: {
						names: page.status.names.map(({ line }) => line),
						links: page.status.links.map(({ line }) => line),
					},
				}),
			}),
		),
	];
	// Each Poyo.ai docs page whose retirement notice records its IDs' keys as provider unsupported.
	const retired = retiredPoyoVideoPages.map(
		(page): WatchedPage => ({
			kind: "rest",
			url: `${page.url}.md`,
			sha256: page.markdownSha256,
			note: `retired: ${page.models.join(", ")}`,
		}),
	);
	return {
		record: sourceRecord,
		catalog: read(sourceRecord.catalog.file),
		openapi: read(sourceRecord.openapi.file),
		pages: [
			...rest,
			...retired,
			...toapis,
			...inventoryPages(toapis),
			...frameSourcePages(),
			...firstFrameSourcePages(rest),
			...evidenceSourcePages(rest),
		].map((page) => {
			const publication = videoMarkdownPublications[page.url];
			return publication && publication.pinned === page.sha256
				? { ...page, publishedSha256: publication.published }
				: page;
		}),
	};
}

/**
 * The pages behind reviewed evidence rules outside the frame bounds (owner decisions, 2026-12-10):
 * each measured Save limit's docs page, which states no output length at the digest its record ran
 * under, and each lifted example container's Poyo.ai docs page, which states no container, the
 * Poyo.ai page that names its maker's model where the ID does not, and its model maker's page,
 * each read by its quoted sections, which states MP4. A page that comes to state a length or
 * another container, or to name another model, is drift. A docs page already watched as a
 * reviewed REST page is not watched twice; its digest must agree.
 */
export function evidenceSourcePages(rest: readonly WatchedPage[] = []): WatchedPage[] {
	const unwatched = (url: string, digest: string, note: string): WatchedPage[] => {
		const watched = rest.find((page) => page.url === url);
		if (watched && watched.sha256 !== digest) throw new Error(`${url} is recorded at two digests.`);
		return watched ? [] : [{ kind: "evidence-source", url, sha256: digest, note }];
	};
	const measured = measuredSaves.flatMap(({ model, operation, page }) =>
		unwatched(page.url, page.sha256, `measured Save: ${model} ${operation}`),
	);
	const containers = exampleContainerReviews.flatMap(({ models, docs, stated }): WatchedPage[] => {
		const note = `example container: ${models.join(", ")}`;
		return [
			...unwatched(docs.url, docs.sha256, note),
			...[...(stated?.named ? [stated.named] : []), ...(stated?.sources ?? [])].map(
				({ url, quote, sections }): WatchedPage => ({
					kind: "evidence-source",
					url,
					note,
					quoted: { quotes: [quote], sections },
				}),
			),
		];
	});
	const layers = [
		poyoLayerEvidence.guide,
		poyoLayerEvidence.openapi,
		poyoLayerEvidence.status,
		poyoLayerEvidence.upload,
	].flatMap(({ url, sha256 }) =>
		unwatched(url, sha256, "Poyo.ai Seedream 5.5 positioned layer contract"),
	);
	return [
		...measured,
		...containers,
		...textFrameEvidencePages(),
		seedanceHevcFramePage,
		...layers,
	];
}

/** A watched redirect as the mirror records it: its status and `Location`, never followed. */
export const redirectText = ({ status, location }: Redirect) => `${status} ${location}\n`;

/**
 * Each G11a inventory page on the docs host that no other entry watches, at its pinned digest, and
 * a redirected page as its pinned status and `Location`. A model guide on `toapis.com` embeds its
 * fetch time, so no digest of it survives a second fetch, and it is not watched.
 */
function inventoryPages(watched: readonly WatchedPage[]): WatchedPage[] {
	const pages = new Map<string, WatchedPage & { models: string[] }>();
	for (const entry of videoInventory.text as readonly InventoryPin[]) {
		const url = `${entry.source}.md`;
		if (new URL(url).host !== "docs.toapis.com" || watched.some((page) => page.url === url))
			continue;
		const digest = entry.redirect ? sha256(redirectText(entry.redirect)) : entry.sha256;
		if (!digest) throw new Error(`The ToAPIs video inventory pins ${url} without a digest.`);
		const known = pages.get(url);
		if (known && known.sha256 !== digest)
			throw new Error(`The ToAPIs video inventory pins ${url} at two digests.`);
		const models = [...(known?.models ?? []), entry.model];
		pages.set(url, {
			kind: "toapis-guide",
			url,
			sha256: digest,
			models,
			note: `G11a inventory: ${models.join(", ")}`,
			...(entry.redirect && { redirect: entry.redirect }),
		});
	}
	return [...pages.values()].map(({ models: _, ...page }) => page);
}

const bflFramePage = "https://docs.bfl.ml/flux_3/flux3_video.md";
const segment = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
// The docs hosts, then the vendors' whose pages bound Poyo.ai's video frames.
const pageHosts = new Set([
	"docs.poyo.ai",
	"docs.toapis.com",
	"kling.ai",
	"docs.dev.runwayml.com",
	"docs.byteplus.com",
	"docs.grok.com",
	"docs.modelstudio.console.alibabacloud.com",
	"www.alibabacloud.com",
	// AI/ML API, a host whose page sizes Hailuo 02 (owner decisions, 2026-12-10).
	"docs.aimlapi.com",
	// Google's Veo 3.1 and text-to-video pages, which state MP4 for the Poyo.ai Veo 3.1 Official
	// IDs' family and for Gemini Omni, which Poyo.ai names as Omni Flash's model.
	"docs.cloud.google.com",
]);
/** The paths a `poyo.ai` page may have: one model's agent-readable page, or its rendered page. */
const modelPage = /^\/models\/[a-z0-9][a-z0-9-]*\/llms\.txt$/;
const renderedModelPage = /^\/models\/[a-z0-9][a-z0-9-]*$/;
const safePath = (path: string) =>
	path.startsWith("/") &&
	path
		.slice(1)
		.split("/")
		.every((part) => segment.test(part));

/**
 * The mirror path of a watched page. Only plain HTTPS paths on the docs hosts, without userinfo,
 * a query or a fragment, are accepted.
 */
export function mirrorPath(url: string) {
	const parsed = new URL(url);
	if (
		parsed.protocol !== "https:" ||
		parsed.username ||
		parsed.password ||
		!(
			pageHosts.has(parsed.host) ||
			url === bflFramePage ||
			url === "https://docs.bfl.ml/flux_3_1/flux31_video_overview.md" ||
			url === seedanceHevcFramePage.url ||
			(parsed.host === "poyo.ai" &&
				(modelPage.test(parsed.pathname) || renderedModelPage.test(parsed.pathname)))
		) ||
		parsed.search ||
		parsed.hash ||
		!safePath(parsed.pathname) ||
		// A bare `?` or `#` leaves `search` and `hash` empty but stays in `href`, so compare the
		// URL with its origin and path alone.
		url !== `${parsed.origin}${parsed.pathname}`
	)
		throw new Error(`Refusing unsafe page URL ${url}.`);
	// A rendered model page sits beside its slug's folder, which holds the slug's llms.txt.
	const rendered = parsed.host === "poyo.ai" && renderedModelPage.test(parsed.pathname);
	return `pages/${parsed.host}${parsed.pathname}${rendered ? ".html" : ""}`;
}

/** The mirror path of a spec the docs index lists, or null for an unsafe path. */
const specPath = (path: string) => (safePath(path) ? `openapi${path}` : null);

/** The largest file a mirror holds: the biggest fetch limit. */
const mirrorFileLimit = 4 * 2 ** 20;

/**
 * A reader over a mirror directory that never leaves it: a relative path whose real path, after
 * every link, is a regular file inside the mirror's real root and within `mirrorFileLimit`.
 */
export function readMirror(dir: string): Mirror {
	const root = realpathSync(dir);
	const within = (file: string) => {
		const inside = relative(root, file);
		return !!inside && !inside.startsWith("..") && !isAbsolute(inside);
	};
	return (path) => {
		if (isAbsolute(path) || !within(resolve(root, path))) return undefined;
		let file: string;
		try {
			file = realpathSync(resolve(root, path));
		} catch {
			return undefined;
		}
		const stat = statSync(file);
		return within(file) && stat.isFile() && stat.size <= mirrorFileLimit
			? readFileSync(file, "utf8")
			: undefined;
	};
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const isObject = (value: Json | undefined): value is { [key: string]: Json } =>
	!!value && typeof value === "object" && !Array.isArray(value);
const own = (value: { [key: string]: Json }, key: string) =>
	Object.hasOwn(value, key) ? value[key] : undefined;

/** The dotted paths at which two values differ. Arrays compare whole, so an enum is one path. */
export function changedPaths(before: Json | undefined, after: Json | undefined, at = ""): string[] {
	if (isObject(before) && isObject(after))
		return [...new Set([...Object.keys(before), ...Object.keys(after)])]
			.sort()
			.flatMap((key) => changedPaths(own(before, key), own(after, key), at ? `${at}.${key}` : key));
	return canonicalJson(before) === canonicalJson(after) ? [] : [at || "(whole value)"];
}

const listPaths = (paths: string[], limit = 8) =>
	paths.length > limit
		? `${paths.slice(0, limit).join(", ")} and ${paths.length - limit} more`
		: paths.join(", ");
const byId = <T extends { model_id: string }>(entries: T[]) =>
	new Map(entries.map((entry) => [entry.model_id, entry]));
type Entry = { model_id: string; category: string } & { [key: string]: Json };

/** Added, removed and changed in-scope entries, in that order and each sorted by ID. */
function entryChanges(source: string, before: string, after: string): Finding[] {
	const old = byId((JSON.parse(before) as { entries: Entry[] }).entries);
	const now = byId((JSON.parse(after) as { entries: Entry[] }).entries);
	const ids = [...new Set([...old.keys(), ...now.keys()])].sort();
	const findings: Finding[] = [];
	for (const id of ids)
		if (!old.has(id))
			findings.push({ source, change: "added", subject: id, detail: now.get(id)?.category });
	for (const id of ids) if (!now.has(id)) findings.push({ source, change: "removed", subject: id });
	for (const id of ids) {
		const paths = old.has(id) && now.has(id) ? changedPaths(old.get(id), now.get(id)) : [];
		if (paths.length)
			findings.push({ source, change: "changed", subject: id, detail: listPaths(paths) });
	}
	return findings;
}

/**
 * Entries that moved between the pinned catalog and the head while the in-scope projection stayed
 * byte-identical. An added or changed entry passes as a notice only when its category is outside
 * the in-scope set and was already present at the pin; any other could be a new media category,
 * so it fails. Removed entries are notices. Null when a model ID repeats, so nothing is compared.
 * An in-scope entry fails on any change, even to a field the projection ignores (a description):
 * that is deliberate, so the weekly job also goes red for such an edit and a review decides it.
 */
function outOfScopeChanges(source: string, pinnedText: string, headText: string) {
	const list = (text: string) => (JSON.parse(text) as { items: Entry[] }).items;
	const [before, after] = [list(pinnedText), list(headText)];
	const [old, now] = [byId(before), byId(after)];
	if (old.size !== before.length || now.size !== after.length) return null;
	const seen = new Set(before.map((item) => item.category));
	const ids = [...new Set([...old.keys(), ...now.keys()])].sort();
	const findings: Finding[] = [];
	const notices: Finding[] = [];
	const classify = (change: Finding["change"], item: Entry) => {
		const reason = inScope(item)
			? "an in-scope category"
			: !seen.has(item.category) && "a category not seen at the pin";
		if (reason)
			findings.push({
				source,
				change,
				subject: item.model_id,
				detail: `${item.category}, ${reason}`,
			});
		else notices.push({ source, change, subject: item.model_id, detail: item.category });
	};
	for (const id of ids) if (!old.has(id)) classify("added", now.get(id) as Entry);
	for (const id of ids) if (!now.has(id)) classify("removed", old.get(id) as Entry);
	for (const id of ids)
		if (old.has(id) && now.has(id) && canonicalJson(old.get(id)) !== canonicalJson(now.get(id)))
			classify("changed", now.get(id) as Entry);
	return { findings, notices };
}

type OpenApiProjection = {
	index: { sha256: string; url: string };
	manifest: { path: string; sha256: string }[];
	models: Record<string, { input: string; spec: string; shared?: true }>;
};

/** Added, removed and changed per-model OpenAPI inputs between two projections. */
function modelChanges(source: string, before: OpenApiProjection, after: OpenApiProjection) {
	const ids = [...new Set([...Object.keys(before.models), ...Object.keys(after.models)])].sort();
	const findings: Finding[] = [];
	for (const id of ids) {
		const [old, now] = [before.models[id], after.models[id]];
		if (!old) findings.push({ source, change: "added", subject: id, detail: `spec ${now.spec}` });
		else if (!now)
			findings.push({ source, change: "removed", subject: id, detail: `spec ${old.spec}` });
		else {
			const details = [
				old.input !== now.input && `input ${short(old.input)} → ${short(now.input)}`,
				old.spec !== now.spec && `spec ${old.spec} → ${now.spec}`,
				!!old.shared !== !!now.shared && (now.shared ? "now shared" : "now its own branch"),
			].filter(Boolean);
			if (details.length)
				findings.push({ source, change: "changed", subject: id, detail: details.join("; ") });
		}
	}
	return findings;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Compares a mirror of the upstream with the baseline: the catalog at the upstream head against
 * the committed projection, the docs index and every OpenAPI spec it lists against the recorded
 * digests and per-model inputs, and every watched page against its recorded digest.
 */
export function drift(baseline: Baseline, read: Mirror): DriftResult {
	const { record } = baseline;
	const findings: Finding[] = [];
	const notices: Finding[] = [];
	// The head revision is untrusted mirror text; only a full commit SHA is reported.
	const head = /^[0-9a-f]{40}$/.exec(read("revision")?.trim() ?? "")?.[0];

	// The catalog at the head, projected exactly as a re-pin would.
	const catalogSource = "Poyo.ai catalog";
	const upstream = read("capability-catalog.json");
	if (upstream === undefined)
		findings.push({
			source: catalogSource,
			change: "unreadable",
			subject: head ?? "upstream head",
		});
	else if (sha256(upstream) !== record.catalog.upstreamSha256) {
		const subject = head ?? "upstream head";
		const digest = `sha256 ${short(record.catalog.upstreamSha256)} → ${short(sha256(upstream))}`;
		try {
			const projected = projectCatalog(upstream, record.catalog.revision);
			const entries = entryChanges(catalogSource, baseline.catalog, projected);
			if (entries.length) {
				findings.push({ source: catalogSource, change: "changed", subject, detail: digest });
				findings.push(...entries);
			} else {
				// The in-scope projection is unchanged, so the pinned catalog shows what moved outside it.
				const pinnedText = read("pinned-capability-catalog.json");
				const outside =
					pinnedText !== undefined && sha256(pinnedText) === record.catalog.upstreamSha256
						? outOfScopeChanges(catalogSource, pinnedText, upstream)
						: undefined;
				const unchanged = `${digest}; the in-scope projection is unchanged`;
				if (outside && !outside.findings.length)
					notices.push(
						{
							source: catalogSource,
							change: "changed",
							subject,
							detail: `${unchanged}, and every entry that moved is outside it, in a category seen at the pin`,
						},
						...outside.notices,
					);
				else {
					findings.push({
						source: catalogSource,
						change: "changed",
						subject,
						detail:
							outside === undefined
								? `${unchanged}, but the pinned catalog could not be verified, so the entries outside it were not compared`
								: outside === null
									? `${unchanged}, but the catalog repeats a model ID, so the entries outside it were not compared`
									: `${unchanged}, but entries outside it moved in a way that could affect eligibility`,
					});
					if (outside) {
						findings.push(...outside.findings);
						notices.push(...outside.notices);
					}
				}
			}
		} catch (error) {
			findings.push({ source: catalogSource, change: "changed", subject, detail: digest });
			findings.push({
				source: catalogSource,
				change: "unprojectable",
				subject,
				detail: errorText(error),
			});
		}
	}

	// The docs index, the specs it lists and each in-scope model's input.
	const committed = JSON.parse(baseline.openapi) as OpenApiProjection;
	const indexSource = "Poyo.ai docs index";
	const index = read("llms.txt");
	let specs = 0;
	if (index === undefined)
		findings.push({ source: indexSource, change: "unreadable", subject: record.openapi.index });
	else {
		if (sha256(index) !== committed.index.sha256)
			findings.push({
				source: indexSource,
				change: "changed",
				subject: record.openapi.index,
				detail: `sha256 ${short(committed.index.sha256)} → ${short(sha256(index))}`,
			});
		let listed: string[] | undefined;
		try {
			listed = indexedSpecs(index);
		} catch (error) {
			findings.push({
				source: indexSource,
				change: "unprojectable",
				subject: record.openapi.index,
				detail: errorText(error),
			});
		}
		if (listed) {
			specs = listed.length;
			const specSource = "OpenAPI spec";
			const recorded = new Map(committed.manifest.map((file) => [file.path, file.sha256]));
			let unreadable = false;
			for (const path of listed) {
				const mirrored = specPath(path);
				const text = mirrored === null ? undefined : read(mirrored);
				if (text === undefined) {
					unreadable = true;
					findings.push({
						source: specSource,
						change: "unreadable",
						subject: path,
						...(mirrored === null && { detail: "unsafe path" }),
					});
				} else if (!recorded.has(path))
					findings.push({
						source: specSource,
						change: "added",
						subject: path,
						detail: `sha256 ${short(sha256(text))}`,
					});
				else if (recorded.get(path) !== sha256(text))
					findings.push({
						source: specSource,
						change: "changed",
						subject: path,
						detail: `sha256 ${short(recorded.get(path) as string)} → ${short(sha256(text))}`,
					});
			}
			for (const path of recorded.keys())
				if (!listed.includes(path))
					findings.push({ source: specSource, change: "removed", subject: path });
			// Each spec that was read is projected as a re-pin would, against the pinned catalog's
			// scope, so the evidence names the inputs a change touches.
			if (!unreadable)
				try {
					const projected = projectOpenApi(
						index,
						(path) => read(specPath(path) as string) as string,
						openApiScope(baseline.catalog, record),
						record.openapi.date,
						new Set(record.openapi.noModelSpecs.paths),
					);
					findings.push(
						...modelChanges("OpenAPI input", committed, JSON.parse(projected) as OpenApiProjection),
					);
				} catch (error) {
					findings.push({
						source: "OpenAPI input",
						change: "unprojectable",
						subject: record.openapi.index,
						detail: errorText(error),
					});
				}
		}
	}

	// Each page behind a reviewed state.
	for (const page of baseline.pages) {
		const source = pageSources[page.kind];
		const text = read(mirrorPath(page.url));
		const digest = text === undefined ? undefined : sha256(text);
		if (digest === undefined)
			findings.push({ source, change: "unreadable", subject: page.url, detail: page.note });
		else if (page.quoted)
			for (const problem of quoteProblems(text as string, page.quoted))
				findings.push({
					source,
					change: "changed",
					subject: page.url,
					detail: `${problem}; reviewed for ${page.note}`,
				});
		else if (digest !== page.sha256 && digest !== page.publishedSha256)
			findings.push({
				source,
				change: "changed",
				subject: page.url,
				detail: page.redirect
					? `answers ${text?.trim() || "no redirect"}, not ${redirectText(page.redirect).trim()}; reviewed for ${page.note}`
					: `sha256 ${short(page.sha256 ?? "none")} → ${short(digest)}; reviewed for ${page.note}`,
			});
		if (page.klingEvidence) {
			const { model, records } = page.klingEvidence;
			const reviewed = klingGuideSources[model];
			if (page.url !== reviewed.url || page.sha256 !== reviewed.sha256)
				findings.push({
					source,
					change: "unprojectable",
					subject: page.url,
					detail: `watched Kling guide differs from the reviewed pin for ${model}`,
				});
			const markdown = digest === reviewed.sha256 ? text : undefined;
			for (const problem of klingEvidenceSetProblems(records, { model, markdown }))
				findings.push({ source, subject: page.url, ...problem });
		}
		// A model page must still meet the one-output conditions, even at an unchanged hash, for
		// text-to-video and, where its rows bind them, the frame modes' (G8) and reference mode's
		// (G8b) prose. A problem its recorded verdict already names stays quiet (G8b): a held page,
		// or a reference-mode sentence on a page whose reference keys are held.
		if (text !== undefined && page.kind === "poyo-model") {
			const recorded = page.verdict;
			const image = recorded?.media === "image";
			const modes: [OutputMode, readonly string[]][] = [
				[image ? "image" : "text", recorded?.problems ?? []],
				...((recorded ? recorded.frames : /first-(?:and-last-)?frame-to-video/.test(page.note))
					? [["frames", recorded?.frames ?? []] as [OutputMode, readonly string[]]]
					: []),
				...(recorded?.references
					? [["reference", recorded.references] as [OutputMode, readonly string[]]]
					: []),
				...(recorded?.edits ? [["edit", recorded.edits] as [OutputMode, readonly string[]]] : []),
			];
			// A reviewed sentence quiets only itself, and only while the page still carries it.
			const reviewed = recorded?.reviewed ?? [];
			const found = new Set<string>();
			for (const sentence of reviewed)
				if (!text.includes(sentence))
					found.add(`reviewed sentence no longer on the page: ${sentence}`);
			for (const [mode, known] of modes)
				for (const problem of outputSchemaProblems(text, mode, reviewed))
					if (!known.includes(problem)) found.add(problem);
			for (const problem of found)
				findings.push({ source, change: "changed", subject: page.url, detail: problem });
		}
		// A descriptor's status route must still read as recorded, even at an unchanged hash (G10a).
		if (text !== undefined && page.status) {
			const found = statusRoute(text);
			const lines = (status: { names: readonly number[]; links: readonly number[] }) =>
				`names lines ${status.names.join(", ") || "none"}, links lines ${status.links.join(", ") || "none"}`;
			const read = {
				names: found.names.map(({ line }) => line),
				links: found.links.map(({ line }) => line),
			};
			if (lines(read) !== lines(page.status))
				findings.push({
					source,
					change: "changed",
					subject: page.url,
					detail: `status route: ${lines(read)}; recorded ${lines(page.status)}`,
				});
		}
	}

	return {
		...(head && { head }),
		findings,
		notices,
		pinned: record.catalog.revision,
		pages: baseline.pages.length,
		specs,
	};
}

/**
 * At a re-pin: the fetched upstream must match its recorded SHA-256, and projecting it must
 * reproduce both committed projections byte for byte.
 */
export function repinCheck(baseline: Baseline, read: Mirror): Finding[] {
	const { record } = baseline;
	let projected: { catalog: string; openapi: string };
	try {
		projected = repin((path) => {
			const text = read(path.startsWith("openapi/") ? (specPath(path.slice(7)) ?? "") : path);
			if (text === undefined) throw new Error(`${path} could not be read from the mirror.`);
			return text;
		}, record);
	} catch (error) {
		return [
			{
				source: "Poyo.ai catalog",
				change: "unprojectable",
				subject: record.catalog.revision,
				detail: errorText(error),
			},
		];
	}
	const findings: Finding[] = [];
	const compare = (source: string, file: string, committed: string, reproduced: string) => {
		if (committed === reproduced) return false;
		findings.push({
			source,
			change: "changed",
			subject: file,
			detail: `committed sha256 ${short(sha256(committed))}, reproduced ${short(sha256(reproduced))}`,
		});
		return true;
	};
	if (
		compare("Poyo.ai catalog projection", record.catalog.file, baseline.catalog, projected.catalog)
	)
		findings.push(
			...entryChanges("Poyo.ai catalog projection", baseline.catalog, projected.catalog),
		);
	if (compare("OpenAPI projection", record.openapi.file, baseline.openapi, projected.openapi))
		findings.push(
			...modelChanges(
				"OpenAPI projection",
				JSON.parse(baseline.openapi) as OpenApiProjection,
				JSON.parse(projected.openapi) as OpenApiProjection,
			),
		);
	return findings;
}

/** The revision HEAD names in a Git smart-HTTP ref advertisement. */
export function headRevision(advertisement: string) {
	for (let at = 0; at < advertisement.length; ) {
		const length = Number.parseInt(advertisement.slice(at, at + 4), 16);
		if (!/^[0-9a-f]{4}$/.test(advertisement.slice(at, at + 4)) || (length > 0 && length < 4))
			throw new Error("The ref advertisement is malformed.");
		if (length === 0) {
			at += 4;
			continue;
		}
		const line = advertisement.slice(at + 4, at + length);
		const match = /^([0-9a-f]{40}) HEAD(?:\0|\n)/.exec(line);
		if (match) return match[1];
		at += length;
	}
	throw new Error("The ref advertisement names no HEAD.");
}

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
const limits = {
	refs: mirrorFileLimit,
	catalog: mirrorFileLimit,
	index: 2 ** 20,
	spec: 2 ** 20,
	page: 2 ** 20,
};

/** The whole fetch stays well under the workflow job's 10 minutes. */
const fetchDeadlineMs = 5 * 60_000;
const pastDeadline = "not fetched: the overall fetch deadline passed";

/** One anonymous GET, bounded in size and time, decoded as strict UTF-8. */
async function getText(fetcher: Fetcher, url: string, maxBytes: number, deadline: AbortSignal) {
	const response = await fetcher(url, {
		redirect: "error",
		signal: AbortSignal.any([AbortSignal.timeout(30_000), deadline]),
	});
	if (!response.ok || !response.body) {
		await response.body?.cancel().catch(() => {});
		throw new Error(`HTTP ${response.status}`);
	}
	const declared = Number(response.headers.get("content-length"));
	if (declared > maxBytes) {
		await response.body.cancel();
		throw new Error("over the size limit");
	}
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let bytes = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			bytes += value.byteLength;
			if (bytes > maxBytes) throw new Error("over the size limit");
			chunks.push(value);
		}
	} catch (error) {
		await reader.cancel().catch(() => {});
		throw error;
	}
	return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
}

/**
 * One anonymous GET that never follows a redirect, recorded as `redirectText`: its status and
 * `Location`, or its status alone when it does not redirect.
 */
async function getRedirect(fetcher: Fetcher, url: string, deadline: AbortSignal) {
	const response = await fetcher(url, {
		redirect: "manual",
		signal: AbortSignal.any([AbortSignal.timeout(30_000), deadline]),
	});
	await response.body?.cancel().catch(() => {});
	const location = response.headers.get("location");
	return location === null
		? `${response.status}\n`
		: redirectText({ status: response.status, location });
}

/**
 * Fetches the upstream into an empty directory in the mirror layout `drift` and `repinCheck`
 * read: at the head, the catalog, the docs index, its specs and every watched page; at the pin,
 * only what a re-pin projects. A file that cannot be fetched, including every one still pending
 * at the overall deadline, is left out and returned as a failure, so the comparison reports it
 * rather than passing.
 */
export async function fetchMirror(
	dir: string,
	baseline: Baseline,
	{
		revision,
		fetcher,
		deadlineMs = fetchDeadlineMs,
	}: { revision: "head" | "pinned"; fetcher: Fetcher; deadlineMs?: number },
) {
	if (readdirSync(dir).length) throw new Error(`The mirror directory ${dir} must be empty.`);
	const { record } = baseline;
	const deadline = AbortSignal.timeout(deadlineMs);
	const failures: { url: string; reason: string }[] = [];
	const save = (path: string, text: string) => {
		const file = join(dir, path);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, text);
	};
	const get = async (url: string, maxBytes: number, redirect = false) => {
		try {
			if (deadline.aborted) throw new Error(pastDeadline);
			return redirect
				? await getRedirect(fetcher, url, deadline)
				: await getText(fetcher, url, maxBytes, deadline);
		} catch (error) {
			failures.push({ url, reason: deadline.aborted ? pastDeadline : errorText(error) });
			return undefined;
		}
	};
	const fetchTo = async (url: string, path: string, maxBytes: number, redirect = false) => {
		const text = await get(url, maxBytes, redirect);
		if (text !== undefined) save(path, text);
		return text;
	};

	// The pinned upstream URL names the repository and the artifact path around the revision.
	const [repository, artifact] = record.catalog.upstream
		.replace("https://raw.githubusercontent.com/", "")
		.split(`/${record.catalog.revision}/`);
	let rev: string | undefined = record.catalog.revision;
	if (revision === "head") {
		const refsUrl = `https://github.com/${repository}.git/info/refs?service=git-upload-pack`;
		const refs = await get(refsUrl, limits.refs);
		try {
			rev = refs === undefined ? undefined : headRevision(refs);
		} catch (error) {
			failures.push({ url: refsUrl, reason: errorText(error) });
			rev = undefined;
		}
	}
	if (rev) {
		save("revision", `${rev}\n`);
		const text = await fetchTo(
			`https://raw.githubusercontent.com/${repository}/${rev}/${artifact}`,
			"capability-catalog.json",
			limits.catalog,
		);
		// A head catalog that differs from the pin is compared entry by entry with the pinned one.
		if (revision === "head" && text !== undefined && sha256(text) !== record.catalog.upstreamSha256)
			await fetchTo(record.catalog.upstream, "pinned-capability-catalog.json", limits.catalog);
	}

	const index = await fetchTo(record.openapi.index, "llms.txt", limits.index);
	let listed: string[] = [];
	try {
		listed = index === undefined ? [] : indexedSpecs(index);
	} catch (error) {
		failures.push({ url: record.openapi.index, reason: errorText(error) });
	}
	const origin = new URL(record.openapi.index).origin;
	// A page can support more than one verdict. Compare every verdict against the same fetch.
	const watched = new Map(
		(revision === "head" ? baseline.pages : []).map((page) => [page.url, page]),
	);
	const jobs = [
		...listed.map((path) => () => {
			const target = specPath(path);
			if (target === null) {
				failures.push({ url: path, reason: "unsafe spec path, not fetched" });
				return Promise.resolve();
			}
			return fetchTo(`${origin}${path}`, target, limits.spec);
		}),
		// A re-pin projects only the catalog and the specs, so it reads no watched page.
		...Array.from(
			watched.values(),
			(page) => () => fetchTo(page.url, mirrorPath(page.url), limits.page, !!page.redirect),
		),
	];
	// A few requests at a time, so one run stays polite to the docs host.
	for (let at = 0; at < jobs.length; at += 6)
		await Promise.all(jobs.slice(at, at + 6).map((job) => job()));
	return failures;
}

const fieldLimit = 200;
const listLimit = 100;
// Control, format (bidi, zero-width), unpaired surrogate and line or paragraph separator characters.
const invisible = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;
// The runner also reads its legacy `##[command]` form anywhere in a line, so no `##[` survives.
const legacyCommand = /##\[/g;

/**
 * Untrusted text as one inline code span on the current line. Invisible and line-breaking
 * characters become visible `\uXXXX` escapes, so no untrusted text starts a line (nor a workflow
 * command) or forms the runner's `##[` command, long text is cut, and the fence is longer than
 * any backtick run inside.
 */
export function untrusted(text: string) {
	let inner = text
		.replace(
			invisible,
			(char) => `\\u${(char.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0")}`,
		)
		.replace(legacyCommand, "#\\u0023[");
	if (inner.length > fieldLimit) {
		const end = /[\uD800-\uDBFF]/.test(inner[fieldLimit - 1]) ? fieldLimit - 1 : fieldLimit;
		inner = `${inner.slice(0, end)}…`;
	}
	if (!inner) return "(empty)";
	const fence = "`".repeat(Math.max(0, ...(inner.match(/`+/g) ?? []).map((run) => run.length)) + 1);
	const pad = /^`|`$|^ .* $/.test(inner) ? " " : "";
	return `${fence}${pad}${inner}${pad}${fence}`;
}

/** At most `listLimit` bullet lines, then one line counting the rest. */
const bullets = <T>(list: T[], line: (item: T) => string, noun: string) => [
	...list.slice(0, listLimit).map((item) => `- ${line(item)}`),
	...(list.length > listLimit ? [`- and ${list.length - listLimit} more ${noun}.`] : []),
];

/**
 * A Markdown report for the terminal and the workflow summary. Every string that came from a
 * fetched source or an error goes through `untrusted`, and each list is capped.
 */
export function renderReport(
	result: Pick<DriftResult, "findings"> & Partial<DriftResult>,
	failures: { url: string; reason: string }[] = [],
	mode: "drift" | "repin" = "drift",
) {
	const lines = [`## ${mode === "repin" ? "Catalog re-pin check" : "Catalog drift"}`, ""];
	if (result.pinned)
		lines.push(
			mode === "repin"
				? `Pinned: Poyo.ai catalog \`${result.pinned}\`.`
				: `Pinned: Poyo.ai catalog \`${result.pinned.slice(0, 7)}\`. Checked the catalog, the docs index, ${result.specs ?? 0} OpenAPI specs it lists and ${result.pages ?? 0} watched pages.`,
		);
	if (result.head) lines.push(`Upstream head: \`${result.head}\`.`);
	lines.push("");
	if (result.findings.length) {
		const count = `${result.findings.length} finding${result.findings.length === 1 ? "" : "s"}`;
		lines.push(
			mode === "repin"
				? `**Not reproduced: ${count}.** Re-project from this mirror before the re-pin lands.`
				: `**Drift: ${count}.** The app keeps its pinned sources until a reviewed re-pin.`,
			"",
			...bullets(
				result.findings,
				({ source, change, subject, detail }) =>
					`${source} ${change}: ${untrusted(subject)}${detail ? ` (${untrusted(detail)})` : ""}`,
				"findings",
			),
		);
	} else
		lines.push(
			mode === "repin"
				? "**Reproduced.** The upstream matches its recorded SHA-256, and projecting it reproduces both committed projections byte for byte."
				: "**No drift.** Every recorded source matches.",
		);
	if (result.notices?.length)
		lines.push(
			"",
			"### Notices",
			"",
			"Outside the in-scope projection, so these cannot change what is eligible.",
			"",
			...bullets(
				result.notices,
				({ source, change, subject, detail }) =>
					`${source} ${change}: ${untrusted(subject)}${detail ? ` (${untrusted(detail)})` : ""}`,
				"notices",
			),
		);
	if (failures.length)
		lines.push(
			"",
			"### Not fetched",
			"",
			...bullets(
				failures,
				({ url, reason }) => `${untrusted(url)}: ${untrusted(reason)}`,
				"sources",
			),
		);
	return `${lines.join("\n")}\n`;
}

/** The options in order, or undefined for any argument that is not one, repeated or incomplete. */
export function parseArgs(args: string[]) {
	const options: { repin: boolean; mirror?: string } = { repin: false };
	for (let at = 0; at < args.length; at += 1) {
		if (args[at] === "--repin" && !options.repin) options.repin = true;
		else if (args[at] === "--mirror" && options.mirror === undefined) {
			const value = args[at + 1];
			if (!value || value.startsWith("-")) return undefined;
			options.mirror = value;
			at += 1;
		} else return undefined;
	}
	return options;
}

if (import.meta.main) {
	const options = parseArgs(process.argv.slice(2));
	if (!options) {
		console.error("Usage: bun scripts/media-catalog/drift.ts [--repin] [--mirror <dir>]");
		process.exit(2);
	}
	const { repin: repinMode, mirror } = options;
	const baseline = committedBaseline();
	let dir = mirror;
	let failures: { url: string; reason: string }[] = [];
	if (!dir) {
		dir = mkdtempSync(join(tmpdir(), "siluet-catalog-drift-"));
		failures = await fetchMirror(dir, baseline, {
			revision: repinMode ? "pinned" : "head",
			fetcher: fetch,
		});
	}
	console.error(`Mirror: ${dir}`);
	const result = repinMode
		? {
				findings: repinCheck(baseline, readMirror(dir)),
				pinned: baseline.record.catalog.revision,
			}
		: drift(baseline, readMirror(dir));
	console.log(renderReport(result, failures, repinMode ? "repin" : "drift"));
	if (result.findings.length || failures.length) process.exitCode = 1;
}
