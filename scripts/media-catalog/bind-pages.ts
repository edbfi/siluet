// bun scripts/media-catalog/bind-pages.ts <directory> <accessed> [slug...]: binds the Poyo.ai model
// pages that carry each text-to-video row's one-output evidence, and its frame operations' (G8) and
// reference mode's (G8b), and the image pages that carry a text-to-image or edit row's. The
// directory holds each fetched `https://poyo.ai/models/<slug>/llms.txt` body as `<slug>.txt`; named
// slugs bind those pages alone. For each page it records the body's SHA-256, the verbatim Output
// Schema section per row and the `outputSchemaProblems()` verdict in page-reviews.json beside the
// page's own hand-read note, and writes every recorded page's notes to video-output-notes.json and
// image-output-notes.json. A page whose body fails a condition is refused, never recorded, unless
// it is a held page (G8b): one whose example names no file is recorded with its problems and that
// example, and writes no note. A sentence the hand-read review quiets is recorded with its reason.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ledger from "../../docs/media-catalog.v1.json";
import { isFrameOperation } from "../../src/lib/shared/media-catalog/frame-roles";
import { type OutputMode, outputSchemaProblems, outputSchemaSection } from "./output-schema";

/**
 * A model page's rows and what was read by hand in its Output Schema. `reviewed` maps each sentence
 * the lexical check would read as several outputs to why it does not promise them; drift re-reads
 * the page with the same sentences, so any other one still fails it.
 */
export type ModelPage = {
	readonly models: readonly string[];
	readonly note: string;
	readonly reviewed?: Readonly<Record<string, string>>;
	/**
	 * The page SHA-256 the reviewed sentences were read at. A changed body refuses to bind until a
	 * review reads it again, so a rebind never carries a review onto new text.
	 */
	readonly reviewedSha256?: string;
};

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
	"wan-2-2-fast": {
		models: ["wan2.2-text-to-video-fast"],
		note: 'Output Schema read by hand: one model-level section on a page naming the text ID. Its example holds one video, `dragon-warrior-output.mp4`, with no mode in the name. No output shape varies by mode and no text-mode prose promises several outputs. The playground labels its 1x control "Select batch run count". The text schema has no count field.',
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
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `default-text-to-video-output-v1.mp4`, a text-to-video example; no text-mode sentence promises several outputs, and the one reference-mode sentence that counts videos counts the input's.",
		reviewedSha256: "9549a87f00787dd8c5ac05bd0d370c8b5ed81346e4b66ce2c1859a7a55fd2e7b",
		reviewed: {
			"Reference or source videos for reference-to-video, up to 5 videos.":
				"It describes the input: `reference_video_urls` takes up to 5 source videos, each 1-15 seconds and 15 seconds in all, and the page's one example response holds one video.",
		},
	},
	"wan-3-0-video-prime": {
		models: [
			"wan3.0-prime-text-to-video",
			"wan3.0-prime-image-to-video",
			"wan3.0-prime-reference-to-video",
		],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `default-text-to-video-output.mp4`, a text-to-video example; no text-mode sentence promises several outputs, and the one reference-mode sentence that counts videos counts the input's.",
		reviewedSha256: "fb3d992f73051fd0ad9ad2aab5c50ef8fccf14a341d4ba18698ca0659d4ca4ce",
		reviewed: {
			"Reference or source videos for reference-to-video, up to 5 videos.":
				"It describes the input: `reference_video_urls` takes up to 5 source videos, each 1-15 seconds and 15 seconds in all, and the page's one example response holds one video.",
		},
	},
	"flux-3": {
		models: ["flux-3/text-to-video", "flux-3/image-to-video", "flux-3/first-last-frame-to-video"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `text-to-video-output.mp4`, a text-to-video example; no text-mode sentence promises several outputs.",
	},
	"flux-3-1": {
		models: [
			"flux-3.1/text-to-video",
			"flux-3.1-fast/text-to-video",
			"flux-3.1/image-to-video",
			"flux-3.1/reference-to-video",
		],
		note: "Output Schema read by hand: the two text IDs, starting-frame ID and reference ID share one model-level Output Schema. Its only example holds one video, `e1-viking-longship-f6c7aaed33b0.mp4`, in `files`. None of these modes has a count field or promises several outputs. The playground at https://poyo.ai/models/flux-3-1 shows “Run 1x” with “Select batch run count” (2026-12-13). The manual (`flux-3-1.md`, line 70) states MP4 at 24 fps with synchronized audio.",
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
	"magi-2": {
		models: ["magi-2"],
		note: 'Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `text-to-video-dialogue-74b0c1bb21e9.mp4`, a text-to-video example; no text-mode sentence promises several outputs, and the one reference-mode sentence that counts videos counts the input\'s. Its docs page agrees: "A finished task returns one MP4 file" (`magi-2.md` line 65).',
	},
	"kling-3-api": {
		models: ["kling-3.0/standard", "kling-3.0/pro", "kling-3.0/4K"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `standard-ancient-ruins-output.mp4`, a standard-model example whose name states no mode, counting for all three IDs, which the Overview lists, under the one model-level section; no text-mode sentence promises several outputs, and multi-shot is one storyboarded clip whose shots share one duration.",
	},
	"kling-3-0-turbo": {
		models: ["kling-3.0-turbo/standard", "kling-3.0-turbo/pro"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `example-output-1.mp4`, whose name states no mode, counting for both IDs under the one model-level section; no text-mode sentence promises several outputs, and multi-shot is one storyboarded clip whose shots share one duration.",
	},
	"kling-o3-api": {
		models: ["kling-o3/standard", "kling-o3/pro", "kling-o3/4K"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `standard-walk-output.mp4`, a standard-model example whose name states no mode, counting for all three IDs, which the Overview lists, under the one model-level section; no text-mode sentence promises several outputs, and multi-shot is one storyboarded clip whose shots share one duration.",
	},
	"kling-4-0": {
		models: ["kling-4.0"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `kling-4-0-default-output-1-d8acadb85c8afb54.mp4`, whose name states no mode; no text-mode sentence promises several outputs, and the sentences that count videos count the reference input's.",
	},
	"kling-4-0-flash": {
		models: ["kling-4.0-flash"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `kling-4-0-flash-default-output-1-39171475c864e959.mp4`, whose name states no mode; no text-mode sentence promises several outputs.",
	},
	"kling-4-5-preview": {
		models: ["kling-4.5-preview"],
		note: "Output Schema read by hand: one model-level example shows one MP4 in `files` (kling-4-5-lantern-1080p-5cfb03ab04b7.mp4). No generation mode promises multiple files. Use the manual’s separate text and frame examples. The mixed Full Example also sends a draft ID, which the API requires alone.",
	},
	"runway-gen-4-5": {
		models: ["runway-gen-4.5"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `paper-boat-output.mp4`. The example names no mode. Neither text nor reference mode has a count field or promises several outputs. The full request (81–92) includes one image and 16:9.",
	},
	"seedance-1-pro": {
		models: ["seedance-1.0-pro"],
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one video, `old-city-cycling.mp4`, whose name states no mode; no text-mode sentence promises several outputs.",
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
	// Since 2026-12-10 the page lists `veo3.1-lite` alone: Poyo.ai retired veo3.1-fast and -quality.
	"veo-3-1": {
		models: ["veo3.1-lite"],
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
/**
 * Image pages: each one-output note binds the page's one example image to the rows' text-to-image
 * and reference edits, under the image modes' prose.
 */
export const imagePages: Readonly<Record<string, ModelPage>> = {
	"seedream-5-0-pro": {
		models: ["seedream-5.0-pro", "seedream-5.0-pro-edit"],
		reviewedSha256: "1a9056c4cffc541bb6322239eab6a0d42bbe10fb40f686a79788edd7ea89daef",
		note: "Output Schema read by hand: one model-level section with a response-field list and one example response whose `files` holds one image, `text-to-image-output.png`, a text-to-image example; the input schema has no count field, and no sentence promises several images but the example label below.",
		reviewed: {
			"Seedream-5.0-Pro Multiple Images:":
				'It labels an example request that sends only `prompt`, `size`, `resolution` and `output_format`, the text example\'s fields: the schema has no count field, the page prices 15 credits per image, and the pinned catalog (`ec73207`) bills 15 credits fixed, per request. BytePlus says of Seedream 5.0 Pro: "Single image generation: `sequential_image_generation` is not supported." (https://docs.byteplus.com/en/docs/ModelArk/1541523, read 2026-12-08).',
		},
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
const imageOperations = ["text-to-image", "reference-image-edit"];

/** The image operations a page binds for one model, as the ledger lists them. */
export function imageOperationsOf(model: string): string[] {
	const row = ledger.providers.poyo.rows.find(
		(candidate) => candidate.contract === "documented" && candidate.ids.includes(model),
	);
	return (row?.operations ?? []).filter((operation) => imageOperations.includes(operation));
}

/**
 * Each mode's Output Schema verdict a page records for the operations its rows take. An image page
 * records text-to-image's as its `problems` and the edits' as `edits`, marked `media: "image"`.
 */
function verdicts(
	body: string,
	entry: ModelPage,
	operationsOf: (model: string) => readonly string[],
	media: "video" | "image",
) {
	const operations = entry.models.flatMap((model) => operationsOf(model));
	const reviewed = Object.keys(entry.reviewed ?? {});
	const read = (mode: OutputMode) => outputSchemaProblems(body, mode, reviewed);
	return {
		problems: read(media === "image" ? "image" : "text"),
		...(operations.some(isFrameOperation) && { frames: read("frames") }),
		...(operations.includes(referenceMode) && { references: read("reference") }),
		...(operations.includes("reference-image-edit") && { edits: read("edit") }),
		...(media === "image" && { media }),
		...(entry.reviewed && { reviewed: entry.reviewed }),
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
	media: "video" | "image" = "video",
): Page {
	const url = modelPageUrl(slug);
	const reviewed = Object.keys(entry.reviewed ?? {});
	const problems = outputSchemaProblems(body, media === "image" ? "image" : "text", reviewed);
	if (problems.length)
		throw new Error(`${url} fails a one-output condition: ${problems.join("; ")}`);
	// A reviewed sentence must still stand on the page, so a stale review never quiets a new one.
	for (const sentence of reviewed)
		if (!body.includes(sentence)) throw new Error(`${url} no longer carries ${sentence}`);
	const sha256 = createHash("sha256").update(body).digest("hex");
	if (reviewed.length && entry.reviewedSha256 !== sha256)
		throw new Error(`${url} changed since its sentences were reviewed: read it again.`);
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
		outputSchema: { sha256, ...verdicts(body, entry, operationsOf, media) },
		note: entry.note,
	};
}

/** An image page's review entry: `bindPage` under the image modes. */
export const bindImagePage = (
	slug: string,
	entry: ModelPage,
	body: string,
	accessed: string,
	operationsOf: (model: string) => readonly string[] = imageOperationsOf,
) => bindPage(slug, entry, body, accessed, operationsOf, "image");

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
		outputSchema: { sha256, ...verdicts(body, entry, operationsOf, "video") },
		note: entry.note,
	};
}

/**
 * The one-output notes a recorded page review carries for its rows: each row's operations, quoting
 * the example's `files` array and the response shape. H3 Max's text keeps its shipped path.
 */
export function notesOf(page: Page, models: readonly string[]) {
	const outputs = (page.outputs ?? {}) as Record<string, Record<string, string>>;
	const first = outputs[models[0]];
	if (!first) return [];
	const quote = filesQuote(Object.values(first)[0]);
	return models.flatMap((model) =>
		Object.keys(outputs[model] ?? {})
			.filter((operation) => model !== "h3-max" || operation !== "text-to-video")
			.map((operation) => ({
				model,
				operation,
				quote,
				shape: shapeQuote,
				source: { kind: "page", url: page.url, sha256: page.sha256 },
			})),
	);
}

/** A list of strings on one line where it fits in 100 columns, as Biome keeps the committed file. */
export const compactLists = (json: string) =>
	json.replace(
		/^(\t*)("[^"\n]*": )?\[\n((?:\t+"(?:[^"\\\n]|\\.)*",?\n)+)\t*\]/gm,
		(whole, indent, key, items) => {
			const line = `${indent}${key ?? ""}[${items
				.trim()
				.split(/,?\n\t*/)
				.join(", ")}]`;
			return line.replace(/\t/g, "    ").length <= 100 ? line : whole;
		},
	);

if (import.meta.main) {
	const [directory, accessed] = process.argv.slice(2);
	if (!directory || !/^\d{4}-\d\d-\d\d$/.test(accessed ?? ""))
		throw new Error("Usage: bind-pages.ts <directory> <YYYY-MM-DD> [slug...]");
	const reviewsPath = new URL("./sources/page-reviews.json", import.meta.url);
	const reviews = JSON.parse(readFileSync(reviewsPath, "utf8")) as { pages: Page[] };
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
	const only = process.argv.slice(4);
	const chosen = (slug: string) => !only.length || only.includes(slug);
	for (const slug of only)
		if (!(slug in heldPages || slug in modelPages || slug in imagePages))
			throw new Error(`No model page is registered as ${slug}.`);
	for (const [slug, entry] of Object.entries(heldPages))
		if (chosen(slug)) record(bindHeldPage(slug, entry, read(slug), accessed));
	for (const [slug, entry] of Object.entries(modelPages))
		if (chosen(slug)) record(bindPage(slug, entry, read(slug), accessed));
	for (const [slug, entry] of Object.entries(imagePages))
		if (chosen(slug)) record(bindImagePage(slug, entry, read(slug), accessed));
	// Every page's notes come from its recorded review, so binding some pages keeps the others'.
	const notesFor = (pages: Readonly<Record<string, ModelPage>>) =>
		Object.entries(pages).flatMap(([slug, entry]) => {
			const page = reviews.pages.find((candidate) => candidate.url === modelPageUrl(slug));
			return page ? notesOf(page, entry.models) : [];
		});
	const notes = notesFor(modelPages);
	const imageNotes = notesFor(imagePages);
	writeFileSync(reviewsPath, `${compactLists(JSON.stringify(reviews, null, "\t"))}\n`);
	const write = (file: string, list: unknown[]) =>
		writeFileSync(
			new URL(`../../src/lib/server/providers/poyo/catalog/${file}`, import.meta.url),
			`${JSON.stringify(list, null, "\t")}\n`,
		);
	write("video-output-notes.json", notes);
	write("image-output-notes.json", imageNotes);
	console.log(
		`${Object.keys(modelPages).length} pages, ${Object.keys(heldPages).length} held, ${Object.keys(imagePages).length} image, ${notes.length + imageNotes.length} notes`,
	);
}
