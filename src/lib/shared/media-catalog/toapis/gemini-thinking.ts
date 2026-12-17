import { canonicalJson } from "../canonical";
import { geminiThinking } from "../gemini-thinking";
import type { AdmittedPage, DescriptorField, PageCombination } from "./descriptor";

const { level, budget } = geminiThinking;
const levels = ["MINIMAL", "LOW", "MEDIUM", "HIGH"] as const;
const flashLevels = ["MINIMAL", "HIGH"] as const;

// G10. Recheck thinking independently when a format guide is re-pinned. A general list on
// Flash's page is narrowed by its model-specific statement on the same line.
const evidence = new Map<
	string,
	{ digest: string; levels: readonly string[]; line: number; budgetLine: number; quote: string }
>([
	[
		"gemini-3-pro-image-official",
		{
			digest: "0135fb6feaa60c4b1724d98299e374d95836c2d8033a467d17d511b55485097e",
			levels,
			line: 178,
			budgetLine: 172,
			quote:
				"Options: `LOW`, `MEDIUM`, `HIGH`, `MINIMAL` (Gemini 3 Pro Image primarily uses `LOW` / `HIGH`)",
		},
	],
	[
		"gemini-3.1-flash-image-official",
		{
			digest: "6de977fb52a139f8413f60f2a7365569a934edbffb8590c4670990129cc8f10e",
			levels: flashLevels,
			line: 177,
			budgetLine: 171,
			quote:
				"Options: `MINIMAL`, `LOW`, `MEDIUM`, `HIGH` (Gemini 3.1 Flash Image supports `MINIMAL` / `HIGH`)",
		},
	],
	[
		"gemini-nano-banana-2.1-official",
		{
			digest: "0c3ea44e12d130484c9970d174178580fc6354153af44f074d663b47a3b0657f",
			levels,
			line: 192,
			budgetLine: 198,
			quote: "Options: `MINIMAL`, `LOW`, `MEDIUM`, `HIGH`",
		},
	],
]);

export function thinkingPage(model: string, operation: string, digest: string) {
	return (
		(operation === "text-to-image" || operation === "reference-image-edit") &&
		evidence.get(model)?.digest === digest
	);
}

export function thinkingSettings(model: string) {
	const pin = evidence.get(model);
	if (!pin) throw new Error(`Missing thinking evidence for ${model}.`);
	const fields: DescriptorField[] = [
		{
			wire: level,
			kind: "enum",
			values: pin.levels,
			optional: true,
			quote: { line: pin.line, quote: pin.quote },
		},
		{
			wire: budget,
			kind: "integer",
			optional: true,
			min: 0,
			max: 24576,
			quote: {
				line: pin.budgetLine,
				quote: "Range: `0` - `24576`, default is determined by the model",
			},
		},
	];
	// Siluet sends one setting at a time. The guides prefer levels but do not define precedence.
	const quote = {
		line: pin.budgetLine - 2,
		quote: "legacy parameter; prefer `thinkingLevel` for Gemini 3+ models",
	};
	const combinations: PageCombination[] = [
		{ when: { [level]: { any: true } }, refuses: { [budget]: [{ any: true }] }, quote },
		{ when: { [budget]: { any: true } }, refuses: { [level]: [{ any: true }] }, quote },
	];
	return { fields, combinations };
}

export function checkThinkingFields(
	page: AdmittedPage,
	model: string,
	operation: string,
	fields: DescriptorField[],
) {
	const names = (wire: string) => wire === level || wire === budget;
	const options = fields.filter(({ wire }) => names(wire));
	const combinations = page.combinations.filter(({ when, refuses }) =>
		[...Object.keys(when), ...Object.keys(refuses)].some(names),
	);
	if (!evidence.has(model) && !options.length && !combinations.length) return;
	if (
		!thinkingPage(model, operation, page.markdownSha256) ||
		canonicalJson({ fields: options, combinations }) !== canonicalJson(thinkingSettings(model))
	)
		throw new Error(`Revalidate thinking evidence for ${model} ${operation}.`);
}

export function validThinking(model: string, value: unknown) {
	if (
		!value ||
		typeof value !== "object" ||
		Array.isArray(value) ||
		Object.keys(value).length !== 1
	)
		return false;
	if (Object.hasOwn(value, "thinkingLevel") && "thinkingLevel" in value)
		return evidence.get(model)?.levels.some((level) => level === value.thinkingLevel) === true;
	if (!Object.hasOwn(value, "thinkingBudget") || !("thinkingBudget" in value)) return false;
	const tokens = value.thinkingBudget;
	return typeof tokens === "number" && Number.isInteger(tokens) && tokens >= 0 && tokens <= 24576;
}
