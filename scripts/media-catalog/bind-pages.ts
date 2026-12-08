// bun scripts/media-catalog/bind-pages.ts <directory> <accessed>: binds the Poyo.ai model pages
// that carry each text-to-video row's one-output evidence, and its frame operations' (G8) and
// reference mode's (G8b). The directory holds each fetched
// `https://poyo.ai/models/<slug>/llms.txt` body as `<slug>.txt`. For each page it records the
// body's SHA-256, the verbatim Output Schema section per row and the `outputSchemaProblems()`
// verdict in page-reviews.json beside the page's own hand-read note, and writes the rows' notes to
// video-output-notes.json. A page whose body fails a condition is refused, never recorded, unless
// it is a held page (G8b): one whose example names no file is recorded with its problems and that
// example, and writes no note.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ledger from "../../docs/media-catalog.v1.json";
import { isFrameOperation } from "../../src/lib/shared/media-catalog/frame-roles";
import { outputSchemaProblems, outputSchemaSection } from "./output-schema";

/** A model page's rows and what was read by hand in its Output Schema. */
export type ModelPage = { readonly models: readonly string[]; readonly note: string };

/** Each slug, the rows its page covers and its hand-read note; `h3-max` keeps its shipped path and takes no note. */
export const modelPages: Readonly<Record<string, ModelPage>> = {
	"ltx-2-5": {
		models: ["ltx-2.5-fast", "ltx-2.5-pro"],
		note: "Output Schema read by hand: one model-level section with a response-field list, one example response whose `files` holds one video, `ramen-stall-text-to-video-c0e9add075d6.mp4`, a text-to-video example; no text-mode sentence promises several outputs.",
	},
	"minimax-h3-max": {
		models: ["h3-max"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `example-output-20260924-cinema-v1-max-default.mp4`, whose name states no mode; no text-mode sentence promises several outputs.",
	},
	"minimax-h3-max-turbo": {
		models: ["h3-max-turbo"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `example-output-20260924-cinema-v1-turbo-default.mp4`, whose name states no mode; no text-mode sentence promises several outputs.",
	},
	"happy-horse": {
		models: ["happy-horse"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `flower-timelapse.mp4`, whose name states no mode; no text-mode sentence promises several outputs.",
	},
	"happy-horse-1-1": {
		models: ["happy-horse-1.1"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `text-to-video-example.mp4`, a text-to-video example; no text-mode sentence promises several outputs.",
	},
	"wan-2-5": {
		models: ["wan2.5-text-to-video"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `dragon-warrior-output.mp4`, whose name states no mode; no text-mode sentence promises several outputs.",
	},
	"wan-2-6": {
		models: ["wan2.6-text-to-video"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `tiny-fox-director-output.mp4`, whose name states no mode; no text-mode sentence promises several outputs.",
	},
	"wan-2-7-video": {
		models: ["wan2.7-text-to-video", "wan2.7-image-to-video", "wan2.7-reference-to-video"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `corporate-interview-output.mp4`, whose name states no mode; no text-mode sentence promises several outputs.",
	},
	"wan-3-0": {
		models: ["wan3.0-text-to-video", "wan3.0-image-to-video", "wan3.0-reference-to-video"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `default-text-to-video-output-v1.mp4`, a text-to-video example; no text-mode sentence promises several outputs.",
	},
	"wan-3-0-video-prime": {
		models: [
			"wan3.0-prime-text-to-video",
			"wan3.0-prime-image-to-video",
			"wan3.0-prime-reference-to-video",
		],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `default-text-to-video-output.mp4`, a text-to-video example; no text-mode sentence promises several outputs.",
	},
	"flux-3": {
		models: ["flux-3/text-to-video", "flux-3/image-to-video", "flux-3/first-last-frame-to-video"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `text-to-video-output.mp4`, a text-to-video example; no text-mode sentence promises several outputs.",
	},
	"flux-3-max": {
		models: ["flux-3-max/text-to-video", "flux-3-max/image-to-video"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `max-t2v-bakery-output-56789cf24b79.mp4`, a text-to-video (t2v) example; no text-mode sentence promises several outputs.",
	},
	"grok-imagine-video-1-5": {
		models: ["grok-imagine-video-1.5"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `swordsman-action-output.mp4`, whose name states no mode; no text-mode sentence promises several outputs.",
	},
	"omni-flash": {
		models: ["omni-flash"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `official-bird-output.webm`, a WebM file whose name states no mode; no text-mode sentence promises several outputs.",
	},
	"gemini-omni-1-1-flash": {
		models: ["gemini-omni-1.1-flash"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `first_last_frames-8ab2d99e2eb4f606.mp4`, a first-and-last-frame example that counts under the one model-level section; no text-mode sentence promises several outputs.",
	},
	"gemini-omni-1-2-flash": {
		models: ["gemini-omni-1.2-flash"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `balloon_first_last_frames-a729878aa2716a74.mp4`, a first-and-last-frame example that counts under the one model-level section; no text-mode sentence promises several outputs.",
	},
	"kling-4-0-flash": {
		models: ["kling-4.0-flash"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `kling-4-0-flash-default-output-1-39171475c864e959.mp4`, whose name states no mode; no text-mode sentence promises several outputs.",
	},
	"runway-gen-4-5": {
		models: ["runway-gen-4.5"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `paper-boat-output.mp4`, whose name states no mode; no text-mode sentence promises several outputs.",
	},
	"seedance-1-pro": {
		models: ["seedance-1.0-pro"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `old-city-cycling.mp4`, whose name states no mode; no text-mode sentence promises several outputs.",
	},
	"seedance-1-5-pro": {
		models: ["seedance-1.5-pro"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `crying-man-fal-output.mp4`, whose name states no mode; no text-mode sentence promises several outputs.",
	},
	"seedance-2": {
		models: ["seedance-2", "seedance-2-fast"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `seedance-2-douro-example.mp4`, on another host, whose name states no mode; no text-mode sentence promises several outputs.",
	},
	"seedance-2-mini": {
		models: ["seedance-2-mini"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `text-to-video-chase-output.mp4`, a text-to-video example; no text-mode sentence promises several outputs.",
	},
	"seedance-2-5": {
		models: ["seedance-2.5"],
		note: "Output Schema read by hand: one model-level section with no response-field list, one example response whose `files` holds one video, `default-multiscene-story-output.mp4`, one multi-scene clip whose name states no mode; no text-mode sentence promises several outputs.",
	},
	"seedance-2-5-flash": {
		models: ["seedance-2.5-flash"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `default-rainy-violinist-720p-1d863c9c28ee.mp4`, whose name states no mode; no text-mode sentence promises several outputs.",
	},
	"veo-3-1": {
		models: ["veo3.1-fast", "veo3.1-quality", "veo3.1-lite"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `lite-blue-whale-output.mp4`, a veo3.1-lite example whose name states no mode; no text-mode sentence promises several outputs.",
	},
	"veo-3-1-official": {
		models: ["veo3.1-fast-official", "veo3.1-quality-official", "veo3.1-lite-official"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `examples-fast-nyc-output.webm`, a WebM file of the fast model whose name states no mode; no text-mode sentence promises several outputs.",
	},
	"pixverse-v6-max": {
		models: ["pixverse-v6-max"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `image-to-video-4bf077a52907f1f1.mp4`, an image-to-video example that counts under the one model-level section; no text-mode sentence promises several outputs.",
	},
	"kling-2-1": {
		models: ["kling-2.1/standard", "kling-2.1/pro"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `standard-city-dawn-output.mp4`, a standard-model example whose name states no mode, counting for both IDs' first-frame mode and for Pro's first-and-last-frame mode, which Standard lacks, under the one model-level section; Kling 2.1 has no text mode, and no frame-mode sentence promises several outputs.",
	},
	"kling-2-5-turbo-pro": {
		models: ["kling-2.5-turbo-pro"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `noble-lord-output.mp4`, whose name states no mode; no text-mode sentence promises several outputs.",
	},
	"kling-2-6": {
		models: ["kling-2.6"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `train-station-reunion-output.mp4`, whose name states no mode; no text-mode sentence promises several outputs.",
	},
	"hailuo-02": {
		models: ["hailuo-02", "hailuo-02-pro"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `standard-cave-output.mp4`, a standard-model example whose name states no mode, counting for both IDs under the one model-level section; no text-mode sentence promises several outputs.",
	},
	"hailuo-2-3": {
		models: ["hailuo-2.3"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `standard-city-storm-output.mp4`, whose name states no mode; no text-mode sentence promises several outputs.",
	},
};
/**
 * Pages whose example names no file (G8b): recorded with their problems and that
 * example, never as one-output evidence. Their reference keys are held (question 11).
 */
export const heldPages: Readonly<Record<string, ModelPage>> = {
	"vidu-q4": {
		models: ["vidu-q4"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one entry with an empty `file_url` and `file_type` `file`, so the example names no file and no container; held with question 11.",
	},
};
export const modelPageUrl = (slug: string) => `https://poyo.ai/models/${slug}/llms.txt`;
export const shapeQuote = "Completed media is in `data.files`.";
/** The example response's one-item `files` array, as the section states it. */
export const filesQuote = (section: string) =>
	/"files": \[\s*\{[^\]]*?\}\s*\]/.exec(section)?.[0] ?? null;

type Page = Record<string, unknown> & { url: string };

/**
 * The operations a page binds for one model: its text-to-video, from G8 its frame operations and
 * from G8b its reference-to-video, as the ledger lists them. A frame-only model ID
 * (`wan3.0-image-to-video`) binds its frames alone, and a reference-only one its references.
 */
export function pageOperationsOf(model: string): string[] {
	const row = ledger.providers.poyo.rows.find(
		(candidate) => candidate.contract === "documented" && candidate.ids.includes(model),
	);
	if (!row) return ["text-to-video"];
	return row.operations.filter(
		(operation) =>
			operation === "text-to-video" || isFrameOperation(operation) || operation === referenceMode,
	);
}

const referenceMode = "reference-to-video";

/** Each mode's Output Schema verdict a page records for the operations its rows take. */
function verdicts(
	body: string,
	models: readonly string[],
	operationsOf: (model: string) => readonly string[],
) {
	const operations = models.flatMap((model) => operationsOf(model));
	return {
		problems: outputSchemaProblems(body),
		...(operations.some(isFrameOperation) && { frames: outputSchemaProblems(body, "frames") }),
		...(operations.includes(referenceMode) && {
			references: outputSchemaProblems(body, "reference"),
		}),
	};
}

/**
 * One page's review entry: the body's SHA-256, the verbatim Output Schema section per row and
 * operation, and its hand-read note. A body that fails a one-output condition for text-to-video is
 * refused, so it is never recorded; a page whose rows take frame operations also records the
 * frame modes' verdict, which a frame note must find clean (G8).
 */
export function bindPage(
	slug: string,
	entry: ModelPage,
	body: string,
	accessed: string,
	operationsOf: (model: string) => readonly string[] = pageOperationsOf,
): Page {
	const url = modelPageUrl(slug);
	const problems = outputSchemaProblems(body);
	if (problems.length)
		throw new Error(`${url} fails a one-output condition: ${problems.join("; ")}`);
	const sha256 = createHash("sha256").update(body).digest("hex");
	const section = outputSchemaSection(body) ?? "";
	return {
		url,
		sha256,
		accessed,
		silent: {},
		outputs: Object.fromEntries(
			entry.models.map((model) => [
				model,
				Object.fromEntries(operationsOf(model).map((operation) => [operation, section])),
			]),
		),
		outputSchema: { sha256, ...verdicts(body, entry.models, operationsOf) },
		note: entry.note,
	};
}

/** Whether the Output Schema's first example response holds one file whose URL is empty. */
function namesNoFile(body: string) {
	const example = /```json\n([\s\S]*?)```/.exec(outputSchemaSection(body) ?? "")?.[1];
	try {
		const files = example === undefined ? undefined : JSON.parse(example)?.data?.files;
		return Array.isArray(files) && files.length === 1 && files[0]?.file_url === "";
	} catch {
		return false;
	}
}

/**
 * A held page's review entry (G8b): the body's SHA-256, each mode's problems and, for each row's
 * reference-to-video, the example `none`, with its hand-read note and no Output Schema section, so
 * no one-output note binds it. A page whose example names a file is bound the ordinary way.
 */
export function bindHeldPage(
	slug: string,
	entry: ModelPage,
	body: string,
	accessed: string,
	operationsOf: (model: string) => readonly string[] = pageOperationsOf,
): Page {
	const url = modelPageUrl(slug);
	if (!namesNoFile(body))
		throw new Error(`${url} names a file in its example: bind it, not hold it.`);
	const sha256 = createHash("sha256").update(body).digest("hex");
	return {
		url,
		sha256,
		accessed,
		silent: {},
		examples: Object.fromEntries(
			entry.models.map((model) => [
				model,
				Object.fromEntries(
					operationsOf(model)
						.filter((operation) => operation === referenceMode)
						.map((operation) => [operation, "none"]),
				),
			]),
		),
		outputSchema: { sha256, ...verdicts(body, entry.models, operationsOf) },
		note: entry.note,
	};
}

if (import.meta.main) {
	const [directory, accessed] = process.argv.slice(2);
	if (!directory || !/^\d{4}-\d\d-\d\d$/.test(accessed ?? ""))
		throw new Error("Usage: bind-pages.ts <directory> <YYYY-MM-DD>");
	const reviewsPath = new URL("./sources/page-reviews.json", import.meta.url);
	const reviews = JSON.parse(readFileSync(reviewsPath, "utf8")) as { pages: Page[] };
	const notes: unknown[] = [];
	const record = (page: Page) => {
		const index = reviews.pages.findIndex((existing) => existing.url === page.url);
		// A page read again at the same digest keeps the date it was first read.
		if (index >= 0 && reviews.pages[index].sha256 === page.sha256)
			page.accessed = reviews.pages[index].accessed;
		if (index < 0) reviews.pages.push(page);
		// A page read again at the same digest keeps what else its review records (G8's `ratios`).
		else
			reviews.pages[index] =
				reviews.pages[index].sha256 === page.sha256 ? { ...reviews.pages[index], ...page } : page;
	};
	const read = (slug: string) => readFileSync(join(directory, `${slug}.txt`), "utf8");
	for (const [slug, entry] of Object.entries(heldPages))
		record(bindHeldPage(slug, entry, read(slug), accessed));
	for (const [slug, entry] of Object.entries(modelPages)) {
		const page = bindPage(slug, entry, read(slug), accessed);
		record(page);
		const outputs = page.outputs as Record<string, Record<string, string>>;
		const quote = filesQuote(Object.values(outputs[entry.models[0]])[0]);
		// H3 Max's text keeps its shipped path; its frame operations derive (G8).
		for (const model of entry.models)
			for (const operation of Object.keys(outputs[model]))
				if (model !== "h3-max" || operation !== "text-to-video")
					notes.push({
						model,
						operation,
						quote,
						shape: shapeQuote,
						source: { kind: "page", url: page.url, sha256: page.sha256 },
					});
	}
	writeFileSync(reviewsPath, `${JSON.stringify(reviews, null, "\t")}\n`);
	writeFileSync(
		new URL("../../src/lib/shared/media-catalog/video-output-notes.json", import.meta.url),
		`${JSON.stringify(notes, null, "\t")}\n`,
	);
	console.log(
		`${Object.keys(modelPages).length} pages, ${Object.keys(heldPages).length} held, ${notes.length} notes`,
	);
}
