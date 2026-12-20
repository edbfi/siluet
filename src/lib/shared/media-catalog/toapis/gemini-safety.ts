import { canonicalJson } from "../canonical";
import { geminiMethods, geminiSafety, geminiThresholds } from "../gemini-safety";
import type { QueueField } from "../queue-row";
import type { ReviewedRule } from "../schema";
import type { AdmittedPage, DescriptorField } from "./descriptor";
import { geminiGuidePins, outputPage } from "./gemini-output";

// Each of the four guides lists the categories ten lines after the safetySettings heading,
// then the two domains at +16 and +22. Siluet requires a threshold and preserves guide order.
const choices = geminiSafety.flatMap(
	({ threshold, method }) =>
		[
			{ wire: threshold, kind: "enum", optional: true, values: geminiThresholds },
			{ wire: method, kind: "enum", optional: true, values: geminiMethods },
		] as const,
);

export function safetyFields(line: number): DescriptorField[] {
	return choices.map((field) => ({
		...field,
		quote:
			field.values === geminiThresholds
				? {
						line: line + 16,
						quote:
							"Options: `OFF`, `BLOCK_NONE`, `BLOCK_LOW_AND_ABOVE`, `BLOCK_MEDIUM_AND_ABOVE`, `BLOCK_ONLY_HIGH`",
					}
				: { line: line + 22, quote: "Options: `SEVERITY`, `PROBABILITY`" },
	}));
}

const byWire = (a: { wire: string }, b: { wire: string }) => a.wire.localeCompare(b.wire);
const safety = ({ wire }: { wire: string }) => wire.startsWith("metadata.safetySettings");

export function completeSafetyFields(fields: readonly QueueField[]) {
	return (
		canonicalJson(fields.filter(safety).sort(byWire)) === canonicalJson(choices.toSorted(byWire))
	);
}

export function checkSafetyFields(
	page: AdmittedPage,
	model: string,
	operation: string,
	fields: DescriptorField[],
) {
	const pin = geminiGuidePins.get(model);
	const options = fields.filter(safety);
	// A held construct on Nano Banana 3 Official is not an offer.
	if (!pin && options.every((field) => field.kind === "construct" && field.gap)) return;
	if (
		!pin ||
		!outputPage(model, operation, page.markdownSha256) ||
		canonicalJson(options.sort(byWire)) !== canonicalJson(safetyFields(pin.safetyLine).sort(byWire))
	)
		throw new Error(`Revalidate safety settings evidence for ${model} ${operation}.`);
}

export const geminiSafetySchema = {
	type: "array",
	minItems: 1,
	maxItems: 5,
	items: { type: "object" },
	description: "Safety settings array for content safety filtering",
} as const;

function validSettings(value: unknown) {
	if (!Array.isArray(value) || value.length < 1 || value.length > geminiSafety.length) return false;
	let previous = -1;
	for (const entry of value) {
		if (
			!entry ||
			typeof entry !== "object" ||
			Array.isArray(entry) ||
			!Object.hasOwn(entry, "category") ||
			!Object.hasOwn(entry, "threshold") ||
			!geminiThresholds.includes(entry.threshold)
		)
			return false;
		const index = geminiSafety.findIndex(({ category }) => category === entry.category);
		if (index <= previous) return false;
		previous = index;
		const method = Object.hasOwn(entry, "method");
		if (
			Object.keys(entry).length !== (method ? 3 : 2) ||
			(method && !geminiMethods.includes(entry.method))
		)
			return false;
	}
	return true;
}

export const geminiSafetyRules = new Map<string, ReviewedRule>(
	Array.from(geminiGuidePins, ([model, { digest }]) => [
		model,
		{
			id: `toapis ${model} safetySettings`,
			model,
			operations: ["text-to-image", "reference-image-edit"],
			source: "catalog",
			schemaSha256: digest,
			field: "safetySettings",
			constructs: ["nested object"],
			quote: geminiSafetySchema.description,
			check: (value) =>
				validSettings(value)
					? null
					: "requires unique categories in guide order, each with a threshold and an optional method",
		},
	]),
);
