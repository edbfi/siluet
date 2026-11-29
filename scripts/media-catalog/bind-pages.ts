// bun scripts/media-catalog/bind-pages.ts <directory> <accessed>: binds the Poyo.ai model pages
// that carry each text-to-video row's one-output evidence. The directory holds each fetched
// `https://poyo.ai/models/<slug>/llms.txt` body as `<slug>.txt`. For each page it records the
// body's SHA-256, the verbatim Output Schema section per row and the `outputSchemaProblems()`
// verdict in page-reviews.json, and writes the rows' notes to video-output-notes.json. A page
// whose body fails a condition is recorded with its problems, so its rows stay pending.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { outputSchemaProblems, outputSchemaSection } from "./output-schema";

/** Each slug and the rows its page covers; `h3-max` keeps its shipped path and takes no note. */
export const modelPages: Readonly<Record<string, readonly string[]>> = {
	"ltx-2-5": ["ltx-2.5-fast", "ltx-2.5-pro"],
	"minimax-h3-max": ["h3-max"],
	"minimax-h3-max-turbo": ["h3-max-turbo"],
	"happy-horse": ["happy-horse"],
	"happy-horse-1-1": ["happy-horse-1.1"],
	"wan-2-5": ["wan2.5-text-to-video"],
	"wan-2-6": ["wan2.6-text-to-video"],
	"wan-2-7-video": ["wan2.7-text-to-video"],
	"wan-3-0": ["wan3.0-text-to-video"],
	"wan-3-0-video-prime": ["wan3.0-prime-text-to-video"],
	"flux-3": ["flux-3/text-to-video"],
	"flux-3-max": ["flux-3-max/text-to-video"],
	"grok-imagine-video-1-5": ["grok-imagine-video-1.5"],
	"omni-flash": ["omni-flash"],
	"gemini-omni-1-1-flash": ["gemini-omni-1.1-flash"],
	"gemini-omni-1-2-flash": ["gemini-omni-1.2-flash"],
	"kling-4-0-flash": ["kling-4.0-flash"],
	"runway-gen-4-5": ["runway-gen-4.5"],
	"seedance-1-pro": ["seedance-1.0-pro"],
	"seedance-1-5-pro": ["seedance-1.5-pro"],
	"seedance-2": ["seedance-2", "seedance-2-fast"],
	"seedance-2-mini": ["seedance-2-mini"],
	"seedance-2-5": ["seedance-2.5"],
	"seedance-2-5-flash": ["seedance-2.5-flash"],
	"veo-3-1": ["veo3.1-fast", "veo3.1-quality", "veo3.1-lite"],
	"veo-3-1-official": ["veo3.1-fast-official", "veo3.1-quality-official", "veo3.1-lite-official"],
	"pixverse-v6-max": ["pixverse-v6-max"],
};
export const modelPageUrl = (slug: string) => `https://poyo.ai/models/${slug}/llms.txt`;
export const shapeQuote = "Completed media is in `data.files`.";
/** The example response's one-item `files` array, as the section states it. */
export const filesQuote = (section: string) =>
	/"files": \[\s*\{[^\]]*?\}\s*\]/.exec(section)?.[0] ?? null;

type Page = Record<string, unknown> & { url: string };

if (import.meta.main) {
	const [directory, accessed] = process.argv.slice(2);
	if (!directory || !/^\d{4}-\d\d-\d\d$/.test(accessed ?? ""))
		throw new Error("Usage: bind-pages.ts <directory> <YYYY-MM-DD>");
	const reviewsPath = new URL("./sources/page-reviews.json", import.meta.url);
	const reviews = JSON.parse(readFileSync(reviewsPath, "utf8")) as { pages: Page[] };
	const notes: unknown[] = [];
	for (const [slug, models] of Object.entries(modelPages)) {
		const body = readFileSync(join(directory, `${slug}.txt`), "utf8");
		const sha256 = createHash("sha256").update(body).digest("hex");
		const section = outputSchemaSection(body) ?? "";
		const problems = outputSchemaProblems(body);
		const url = modelPageUrl(slug);
		const page: Page = {
			url,
			sha256,
			accessed,
			silent: {},
			outputs: Object.fromEntries(models.map((model) => [model, { "text-to-video": section }])),
			outputSchema: { sha256, problems },
			note: "Output Schema read by hand: one model-level section with one example response and one response shape, and no text-mode sentence promising several outputs.",
		};
		const index = reviews.pages.findIndex((entry) => entry.url === url);
		if (index < 0) reviews.pages.push(page);
		else reviews.pages[index] = page;
		const quote = filesQuote(section);
		for (const model of models.filter((model) => model !== "h3-max"))
			notes.push({
				model,
				operation: "text-to-video",
				quote,
				shape: shapeQuote,
				source: { kind: "page", url, sha256 },
			});
	}
	writeFileSync(reviewsPath, `${JSON.stringify(reviews, null, "\t")}\n`);
	writeFileSync(
		new URL("../../src/lib/shared/media-catalog/video-output-notes.json", import.meta.url),
		`${JSON.stringify(notes, null, "\t")}\n`,
	);
	console.log(`${Object.keys(modelPages).length} pages, ${notes.length} notes`);
}
