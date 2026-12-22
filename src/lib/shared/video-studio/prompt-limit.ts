import { grouped } from "../text";
/**
 * Siluet's video prompt envelope in UTF-8 bytes: a release choice for the first saved video
 * composer, not a provider limit (catalog engine spec, "Where schema and page are silent").
 */
export const videoPromptBytes = 4000;

/**
 * A video prompt's limit: a documented limit of L code points is checked as at most L code points
 * and at most 4L UTF-8 bytes (spec, "Comparison rule"); a silent row keeps the byte envelope.
 */
export type PromptLimit = { readonly maxCodePoints?: number; readonly maxBytes: number };

/** The envelope where neither schema nor page states a limit. */
export const promptEnvelope: PromptLimit = { maxBytes: videoPromptBytes };

/** The limit Poyo.ai documents for a prompt of L code points. */
export const documentedPrompt = (codePoints: number) => ({
	maxCodePoints: codePoints,
	maxBytes: 4 * codePoints,
});

/** Code points allowed in a `happy-horse` prompt: 2,500 with any Han character, else 5,000. */
export function happyHorsePromptLimit(prompt: string) {
	return /\p{Script=Han}/u.test(prompt) ? 2500 : 5000;
}

/** The prompt's size in the limit's own unit, as the composer shows it. */
export function promptSize(limit: PromptLimit, prompt: string) {
	const text = prompt.trim();
	return limit.maxCodePoints === undefined
		? { used: new TextEncoder().encode(text).length, of: limit.maxBytes, unit: "UTF-8 bytes" }
		: { used: [...text].length, of: limit.maxCodePoints, unit: "characters" };
}

/** Why a trimmed prompt is over its limit, in the composer's words, or null. */
export function promptProblem(limit: PromptLimit, prompt: string) {
	const text = prompt.trim();
	const bytes = new TextEncoder().encode(text).length;
	if (limit.maxCodePoints !== undefined && [...text].length > limit.maxCodePoints)
		return `Shorten the prompt to ${grouped(limit.maxCodePoints)} characters.`;
	if (bytes > limit.maxBytes)
		return `Shorten the prompt to ${grouped(limit.maxBytes)} UTF-8 bytes.`;
	return null;
}
