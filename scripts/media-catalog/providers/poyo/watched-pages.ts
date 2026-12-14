import { exampleContainerReviews } from "../../../../src/lib/server/providers/poyo/example-containers";
import { poyoLayerEvidence } from "../../../../src/lib/server/providers/poyo/layer-evidence";
import { measuredSaves } from "../../../../src/lib/server/providers/poyo/measured-saves";
import { retiredPoyoVideoPages } from "../../../../src/lib/server/providers/poyo/retired-video";
import type { WatchedPage } from "../../drift/sources";
import { type OutputMode, outputSchemaProblems } from "../../output-schema";
import { seedanceHevcFramePage } from "../../seedance-hevc-evidence";
import pageReviews from "../../sources/page-reviews.json";
import { textFrameEvidencePages } from "../../text-frame-evidence";

/** Reviewed pages carry the notes that explain each digest in the report. */
export function poyoReviewedPages() {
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
	// Each Poyo.ai docs page whose retirement notice records its IDs' keys as provider unsupported.
	const retired = retiredPoyoVideoPages.map(
		(page): WatchedPage => ({
			kind: "rest",
			url: `${page.url}.md`,
			sha256: page.markdownSha256,
			note: `retired: ${page.models.join(", ")}`,
		}),
	);
	return { rest, retired };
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

// A model page must still meet the one-output conditions, even at an unchanged hash, for
// text-to-video and, where its rows bind them, the frame modes' (G8) and reference mode's
// (G8b) prose. A problem its recorded verdict already names stays quiet (G8b): a held page,
// or a reference-mode sentence on a page whose reference keys are held.
export function modelPageProblems(page: WatchedPage, text: string) {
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
		if (!text.includes(sentence)) found.add(`reviewed sentence no longer on the page: ${sentence}`);
	for (const [mode, known] of modes)
		for (const problem of outputSchemaProblems(text, mode, reviewed))
			if (!known.includes(problem)) found.add(problem);
	return found;
}
