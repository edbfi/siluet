// Whether a Poyo.ai model page (`https://poyo.ai/models/<slug>/llms.txt`) states one output shape
// for text-to-video, the frame modes or reference mode (catalog engine spec, "A model page's result
// example"), or, on an image page, for text-to-image and reference edits. A page's example from another mode counts only when the page has one model-level
// Output Schema, no output shape that varies by mode, and no text-mode prose promising several
// outputs. The binding step records this verdict beside the page's hash, and drift re-checks it on
// every mirrored page.

// A level 4–6 subheading, and any example under it, stays inside the section.
const sectionEnd = /^#{1,3} /;
const outputHeading = /^### Output Schema\s*$/;

/** The model-level Output Schema section: its heading up to the next level 1–3 heading. */
export function outputSchemaSection(body: string) {
	const lines = body.split("\n");
	const start = lines.findIndex((line) => outputHeading.test(line));
	if (start < 0) return null;
	const end = lines.findIndex((line, index) => index > start && sectionEnd.test(line));
	return lines.slice(start, end < 0 ? undefined : end).join("\n");
}

/** Prose outside fenced code blocks, where a label or a sentence would name a mode. */
const prose = (text: string) => text.replace(/```[\s\S]*?```/g, "");

const modeLabel =
	/text-to-video|image-to-video|text[- ]to[- ]image|image[- ]to[- ]image|first[ /-]?(?:and[ -])?last|frame-to-video|keyframe|reference|video-edit|\bedit(?:ing)?\b|multi-shot/i;
const textMode = /text-to-video|text input|from text/i;
// The frame modes' prose (G8): a sentence about image input or a starting or ending frame.
const frameMode =
	/image-to-video|first[ -]frame|last[ -]frame|starting frame|start frame|ending frame|end frame|image input|from an image|frame mode|image mode/i;
// Reference mode's prose (G8b): a sentence about references or reference-to-video.
const referenceMode = /reference/i;
const modeProse = { text: textMode, frames: frameMode, reference: referenceMode } as const;
const modeNames = { text: "text", frames: "frame", reference: "reference" } as const;
// A count above one: "up to 4 videos", "two outputs", "multiple files", "a batch of".
const several =
	/\b(?:up to\s+)?(?:[2-9]|\d{2,}|two|three|four|five|multiple|several)\s+(?:videos|outputs|files)\b|\bbatch of\b/i;
// An image page's modes. Its input lists count images too ("1-10 images"), so a count above one
// reads as an output only after a verb that makes one, per request ("Output count: up to 4 images
// per request"), or as "multiple images", "image sets".
const severalImages =
	/\b(?:returns?|generates?|produces?|outputs?|creates?|makes?)\b[^.:]*?\b(?:up to\s+)?(?:[2-9]|\d{2,}|two|three|four|five|multiple|several)\s+(?:images|outputs|files)\b|\b(?:up to\s+)?(?:[2-9]|\d{2,}|two|three|four|five|multiple|several)\s+(?:images|outputs|files)\s+(?:per|each|for every)\s+(?:request|call|task|generation|run)\b|\b(?:multiple|several)\s+(?:images|outputs)\b|\bbatch of\b|\bimage sets?\b/i;
const textImageMode = /text[- ]to[- ]image|from text|text input|text prompt/i;
const editMode = /\bedit|reference|image[- ]to[- ]image/i;
/**
 * An image page's sentence counts against a mode unless it names only the other mode: a sentence
 * that names neither, such as an example label, could describe either.
 */
const imageModes = {
	image: { own: textImageMode, other: editMode, name: "text-to-image" },
	edit: { own: editMode, other: textImageMode, name: "edit" },
} as const;
export type OutputMode = "text" | "frames" | "reference" | keyof typeof imageModes;

/**
 * Whether the section's first example response lists exactly one file of this type in `data.files`,
 * and names it.
 */
function oneFile(section: string, type: "video" | "image") {
	const example = /```json\n([\s\S]*?)```/.exec(section)?.[1];
	try {
		const files = example === undefined ? undefined : JSON.parse(example)?.data?.files;
		return (
			Array.isArray(files) &&
			files.length === 1 &&
			files[0]?.file_type === type &&
			typeof files[0]?.file_url === "string" &&
			files[0].file_url !== ""
		);
	} catch {
		return false;
	}
}

/** The mode's sentences that promise several outputs, each trimmed. */
function promises(body: string, mode: OutputMode) {
	const sentences = prose(body)
		.split(/(?<=[.!?])\s+|\n+/)
		.map((sentence) => sentence.trim());
	if (mode === "image" || mode === "edit") {
		const { own, other } = imageModes[mode];
		return sentences.filter(
			(sentence) => severalImages.test(sentence) && (own.test(sentence) || !other.test(sentence)),
		);
	}
	return sentences.filter((sentence) => modeProse[mode].test(sentence) && several.test(sentence));
}

/**
 * One problem per condition the body fails: more or fewer than one model-level Output Schema, an
 * output shape that varies by mode, an example response whose `files` array is not one video (one
 * image for the image modes), or a sentence of the mode's own prose (text-to-video, the frame modes
 * from G8, reference mode from G8b, text-to-image or edits) promising several outputs. The last
 * check is lexical: it sees a contradiction within one sentence, not one spread across sentences.
 * A sentence a page review reads by hand (`reviewed`, the trimmed sentence) is not a problem.
 */
export function outputSchemaProblems(
	body: string,
	mode: OutputMode = "text",
	reviewed: readonly string[] = [],
): string[] {
	const problems: string[] = [];
	const count = body.split("\n").filter((line) => outputHeading.test(line)).length;
	if (count !== 1)
		problems.push(`the page has ${count} Output Schema sections, not one model-level section`);
	const section = outputSchemaSection(body) ?? "";
	const examples = (section.match(/```json/g) ?? []).length;
	const byMode =
		examples !== 1 ||
		/^#{4,6} /m.test(section) ||
		/^\s*\|/m.test(section) ||
		modeLabel.test(prose(section));
	if (byMode) problems.push("the Output Schema varies by mode or holds other than one example");
	const type = mode === "image" || mode === "edit" ? "image" : "video";
	if (!oneFile(section, type))
		problems.push(`the example response's files array holds other than one ${type}`);
	const sentences = promises(body, mode).filter((sentence) => !reviewed.includes(sentence));
	if (sentences.length)
		problems.push(
			`${mode === "image" || mode === "edit" ? imageModes[mode].name : `${modeNames[mode]}-mode`} prose promises several outputs: ${JSON.stringify(sentences[0])}`,
		);
	return problems;
}
