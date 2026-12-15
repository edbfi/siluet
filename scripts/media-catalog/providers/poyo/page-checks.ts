import { translator } from "../../../../src/lib/server/providers/poyo/catalog/image/translator";
import type { WatchedPage } from "../../drift/sources";
import { type OutputMode, outputSchemaProblems } from "../../output-schema";

// A model page must still meet the one-output conditions, even at an unchanged hash, for
// text-to-video and, where its rows bind them, the frame modes' (G8) and reference mode's
// (G8b) prose. A problem its recorded verdict already names stays quiet (G8b): a held page,
// or a reference-mode sentence on a page whose reference keys are held.
export function modelPageProblems(page: WatchedPage, text: string) {
	// G5 uses this guide for input limits. Its generic file placeholder makes no output
	// claim. comparePage still checks the entire guide against the reviewed digest.
	if (page.url === translator.page.url && page.sha256 === translator.page.sha256)
		return new Set<string>();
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
