// When a derived row can Queue (catalog engine spec, "When a row can Review and Queue"). The
// deriver checks the static conditions when it writes the queue projection; the server's derived
// Review and Queue (services/queue/submission.ts) and the browser's Review (ImageReview.svelte)
// check D4, the price consent and the key.
import { isKlingSet } from "../gallery/kling-image-set";
import { type DerivedVerifiedOperation, derivedVerifiedOperations } from "./derived-verified";
import { isVideoQueueOperation } from "./queue-row";

/** The input class G6b qualifies on minimax-h3-image's edit: 11–16 ordered references. */
export const manyReferencesClass = "more than 10 references";
/** The input class G6b qualifies on ideogram-v4.6-edit: `reference_image_urls` as guides. */
export const secondRoleClass = "second-role reference";

/** Operations the derived image path supports. */
export const imageOperations: ReadonlySet<string> = new Set([
	"text-to-image",
	"reference-image-edit",
	"image-background-removal",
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
 * as an enum; anything else keeps its own kind as its class.
 */
export function optionClass({ field, kind, domain }: OptionShape) {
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

/** Shown on every derived Poyo.ai Review (spec, condition 5). */
export const poyoAccessNote =
	"Poyo.ai does not publish per-key model access. Siluet has checked only that this key works.";
/** ToAPIs lists the models each key can use; Siluet reads that list before a ToAPIs row queues. */
export const toapisAccessNote =
	"ToAPIs lists the models this key can use. Siluet queues only a model that list includes.";

/**
 * The D4 states a derived row may queue in: the projection admits only these. A closed-absent row
 * queues after its acknowledgement (G6), which the server checks at claim (`submission.ts`).
 */
export const queueingD4: readonly string[] = ["declared", "open-absent", "closed-absent"];
