// When a derived row can Queue (catalog engine spec, "When a row can Review and Queue"). The
// deriver checks the static conditions when it writes the queue projection; the server's derived
// Review and Queue (services/queue/submission.ts) and the browser's Review (ImageReview.svelte)
// check D4, the price consent and the key.

import { isKlingSet } from "../gallery/kling-image-set";
import { type DerivedVerifiedOperation, derivedVerifiedOperations } from "./derived-verified";
import { geminiOutput } from "./gemini-output";
import { geminiSafety } from "./gemini-safety";
import { geminiThinking } from "./gemini-thinking";
import { promptOptimizationWire } from "./prompt-optimization";
import { isVideoQueueOperation } from "./queue-row";
import { seedreamSearchWire } from "./seedream-search";
import { nanoThinkingWire } from "./toapis-nano";

export {
	manyReferencesClass,
	maskClass,
	poyoAccessNote,
	secondRoleClass,
	toapisAccessNote,
} from "./review-evidence";

/** Operations the derived image path supports. */
export const imageOperations: ReadonlySet<string> = new Set([
	"text-to-image",
	"reference-image-edit",
	"localized-mask-image-edit",
	"image-background-removal",
	"image-translation",
]);

/**
 * The option classes the Poyo.ai image family has qualified on a verified representative (spec,
 * "Families and admission"): Seedream 5.5's prompt, enums and formats, qwen-image-2.1's boolean
 * (`prompt_extend`) and integer (`seed`), and mai-image-2.7's custom `WIDTHxHEIGHT` size (G6),
 * plus each class a registered image representative names, such as G6b's input classes. A video
 * representative's classes qualify only the video family. A row that sends any other class stays
 * pending.
 */
export function qualifiedClasses(
	operations: readonly DerivedVerifiedOperation[] = derivedVerifiedOperations,
	provider: "poyo" | "toapis" = "poyo",
): readonly string[] {
	const registered = operations
		.filter(
			({ key }) =>
				key.provider === provider && (imageOperations.has(key.operation) || isKlingSet(key)),
		)
		.flatMap(({ classes }) => classes);
	if (provider === "toapis") return [...new Set(["prompt", "output_format", ...registered])];
	return [
		...new Set([
			"prompt",
			"enum",
			"output_format",
			"boolean",
			"integer",
			"custom size",
			...registered,
		]),
	];
}

/**
 * The option classes the Poyo.ai video family has qualified: `h3-max`'s prompt, enums and integer
 * `duration`, `wan3.0-text-to-video`'s boolean (`audio`) and optional integer `seed`, and
 * `wan2.5-text-to-video`'s free text under the 4,000-byte envelope (G7), plus each class a
 * registered video representative names, such as `h3-max`'s `frames` (G8) and, once a reference
 * operation registers it, `image references` (G8b). A row that sends any other class stays pending.
 */
export function videoQualifiedClasses(
	operations: readonly DerivedVerifiedOperation[] = derivedVerifiedOperations,
): readonly string[] {
	if (operations === derivedVerifiedOperations) {
		registeredVideoClasses ??= videoClassesOf(operations);
		return registeredVideoClasses;
	}
	return videoClassesOf(operations);
}
// The registered representatives' classes, read once.
let registeredVideoClasses: readonly string[] | undefined;

function videoClassesOf(operations: readonly DerivedVerifiedOperation[]): readonly string[] {
	const registered = operations
		.filter(({ key }) => key.provider === "poyo" && isVideoQueueOperation(key.operation))
		.flatMap(({ classes }) => classes);
	return [
		...new Set([
			"prompt",
			"enum",
			"integer",
			"boolean",
			"optional seed",
			"free text",
			...registered,
		]),
	];
}

/** A derived option's field, kind and documented domain. */
export type OptionShape = {
	readonly field: string;
	readonly kind: string;
	readonly domain: { readonly values?: readonly unknown[] };
};

/**
 * The class of one option the row sends. A reviewed rule whose domain is a listed set projects
 * as an enum. Some scalar controls, including web search, send nested objects.
 */
export function optionClass({ field, kind, domain }: OptionShape) {
	if (kind === "color" && field === "colors") return "nested object";
	if (kind === "color" && field === "background_color") return "anyOf";
	if (
		kind === "enum" &&
		(field === promptOptimizationWire ||
			field === seedreamSearchWire ||
			field === "tools" ||
			field === nanoThinkingWire ||
			field === geminiOutput.mime ||
			geminiSafety.some(({ threshold, method }) => field === threshold || field === method) ||
			field === geminiThinking.level)
	)
		return "nested object";
	if (kind === "integer" && (field === geminiOutput.quality || field === geminiThinking.budget))
		return "nested object";
	if (field === "prompt") return "prompt";
	if (field === "output_format") return "output_format";
	if (kind === "enum" || (kind === "rule" && domain.values)) return "enum";
	return kind === "free-text" ? "free text" : kind;
}

/** The class of a custom `WIDTHxHEIGHT` range beside a size's listed values. */
export const customSizeClass = "custom size";

/** The class a field's custom range adds, or null when it has none. */
export const customClass = ({ custom }: { readonly custom?: { readonly range?: unknown } }) =>
	custom?.range ? customSizeClass : null;

/** The pending reason a row takes when it sends an unqualified class. */
export const unqualifiedClass = (name: string) => `class not yet qualified: ${name}`;

/**
 * The D4 states a derived row may queue in: the projection admits only these. A closed-absent row
 * queues after its acknowledgement (G6), which the server checks at claim (`submission.ts`).
 */
export const queueingD4: readonly string[] = ["declared", "open-absent", "closed-absent"];
