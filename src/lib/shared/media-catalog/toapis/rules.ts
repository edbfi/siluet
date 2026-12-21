// ToAPIs body rules for custom sizes, typed ratios and nested options (G10a D3).
// Each check is bound to the exact page digest and operation. The browser offers the
// corresponding enum, range or ratio, never a free-form object.

import { customSizeError, typedRatioError } from "../custom-size";
import { geminiOutput } from "../gemini-output";
import { geminiThinking } from "../gemini-thinking";
import { promptOptimizationWire } from "../prompt-optimization";
import type { ReviewedRule } from "../schema";
import { nanoStandardModel, nanoThinkingLevels, nanoThinkingWire } from "../toapis-nano";
import { toapisAdmittedPages } from "./descriptors";
import { outputPage, validOutputOptions } from "./gemini-output";
import { geminiSafetyRules } from "./gemini-safety";
import { thinkingPage, validThinking } from "./gemini-thinking";
import { seedreamSearchRule } from "./seedream-5.0";

/**
 * A sequential set's `metadata.sequential_image_generation_options` (T3): exactly `{max_images: N}`
 * with N a whole number from 2 to the page's maximum. The server checks N equals `n`. Its
 * `image_urls` and `n` stay within the page's total, as on Poyo.ai's `seedream-4-edit`
 * (`rules.ts`); that rule replaces no construct, it adds the check.
 */
const sequentialRules = toapisAdmittedPages.flatMap((page): ReviewedRule[] => {
	const sequential = page.sequential;
	if (!sequential) return [];
	return [
		{
			id: `toapis ${page.models.join(", ")} sequential_image_generation_options`,
			model: page.models[0],
			models: page.models,
			operations: ["sequential-image-set"],
			source: "catalog",
			schemaSha256: page.markdownSha256,
			field: "sequential_image_generation_options",
			constructs: ["nested object"],
			quote: sequential.maxImages.quote,
			check: (value) => {
				const max =
					typeof value === "object" && value !== null && !Array.isArray(value)
						? (value as Record<string, unknown>).max_images
						: undefined;
				return Object.keys(value ?? {}).length === 1 &&
					typeof max === "number" &&
					Number.isSafeInteger(max) &&
					max >= 2 &&
					max <= sequential.max
					? null
					: `is not {max_images: N} with N from 2 to ${sequential.max}`;
			},
		},
		{
			id: `toapis ${page.models.join(", ")} image_urls total`,
			model: page.models[0],
			models: page.models,
			operations: ["sequential-image-set"],
			source: "catalog",
			schemaSha256: page.markdownSha256,
			field: "image_urls",
			constructs: [],
			quote: sequential.totalQuote.quote,
			check: (value, body) =>
				Array.isArray(value) &&
				value.length + (typeof body.n === "number" ? body.n : 1) > sequential.total
					? `with n exceeds the documented total of ${sequential.total}`
					: null,
		},
	];
});

// A descriptor re-pin needs a fresh review of Standard before it inherits this rule.
const reviewedPromptPages = new Map([
	["doubao-seedream-4-5", "4ed5f0ff1f68fa39e0138a390a15475d85e358c3ebfab17893bc17c794c4c671"],
	["doubao-seedream-5-0", "b723fa0966ed71bb14cab5be0646083c3892bd40a6a80ff18f15d07d9cbf60e5"],
	["doubao-seedream-5-0-lite", "d18e46bb8782f56e10e99a7bcff4c22a4b8c0d4213e20c3d606b64a8ebb99b07"],
	["doubao-seedream-5-0-pro", "23663c392970a3a054edd9d98577769d44241fd1dc13aee142955956bf53fb0b"],
	[
		"doubao-seedream-5-0-pro-global",
		"23663c392970a3a054edd9d98577769d44241fd1dc13aee142955956bf53fb0b",
	],
]);

const fieldRules = toapisAdmittedPages.flatMap((page) =>
	page.fields.flatMap((field): ReviewedRule[] => {
		if (
			field.wire === geminiOutput.mime &&
			outputPage(page.models[0], "text-to-image", page.markdownSha256)
		) {
			return [
				{
					id: `toapis ${page.models[0]} imageOutputOptions`,
					model: page.models[0],
					operations: ["text-to-image", "reference-image-edit"],
					source: "catalog",
					schemaSha256: page.markdownSha256,
					field: "imageOutputOptions",
					constructs: ["nested object"],
					quote: field.quote.quote,
					check: (value) =>
						validOutputOptions(value)
							? null
							: "requires a supported mimeType and allows compressionQuality only for JPEG",
				},
			];
		}
		if (
			field.wire === geminiThinking.level &&
			thinkingPage(page.models[0], "text-to-image", page.markdownSha256)
		) {
			return [
				{
					id: `toapis ${page.models[0]} thinkingConfig`,
					model: page.models[0],
					operations: ["text-to-image", "reference-image-edit"],
					source: "catalog",
					schemaSha256: page.markdownSha256,
					field: "thinkingConfig",
					constructs: ["nested object"],
					quote: field.quote.quote,
					check: (value) =>
						validThinking(page.models[0], value)
							? null
							: "requires one supported thinkingLevel or a whole thinkingBudget from 0 to 24576",
				},
			];
		}
		if (
			field.wire === nanoThinkingWire &&
			field.kind === "enum" &&
			page.models[0] === nanoStandardModel &&
			page.markdownSha256 === "0b6c3deb2a9a181877f560635fd75ee5f9592a3bad9c0158a1051ebbd5dbbec4"
		) {
			return [
				{
					id: "toapis Nano Banana 3 Standard thinkingConfig",
					model: nanoStandardModel,
					operations: ["text-to-image", "reference-image-edit"],
					source: "catalog",
					schemaSha256: page.markdownSha256,
					field: "thinkingConfig",
					constructs: ["nested object"],
					quote: field.quote.quote,
					check: (value) =>
						typeof value === "object" &&
						value !== null &&
						!Array.isArray(value) &&
						Object.keys(value).length === 1 &&
						Object.hasOwn(value, "thinkingLevel") &&
						"thinkingLevel" in value &&
						nanoThinkingLevels.some((level) => level === value.thinkingLevel)
							? null
							: "must contain only a supported thinkingLevel",
				},
			];
		}
		// Only the reviewed mode is selectable. The same wire on 4.0 remains a held construct.
		if (field.wire === promptOptimizationWire && field.kind === "enum") {
			const schemaSha256 = reviewedPromptPages.get(page.models[0]);
			if (schemaSha256 !== page.markdownSha256) return [];
			return [
				{
					id: `toapis ${page.models[0]} optimize_prompt_options`,
					model: page.models[0],
					models: page.models.filter((model) => reviewedPromptPages.get(model) === schemaSha256),
					operations: [
						"text-to-image",
						"reference-image-edit",
						...(page.sequential ? ["sequential-image-set"] : []),
					],
					source: "catalog",
					schemaSha256,
					field: "optimize_prompt_options",
					constructs: ["nested object"],
					quote: field.quote.quote,
					check: (value) =>
						typeof value === "object" &&
						value !== null &&
						!Array.isArray(value) &&
						Object.keys(value).length === 1 &&
						Object.hasOwn(value, "mode") &&
						"mode" in value &&
						value.mode === "standard"
							? null
							: 'must contain only mode "standard"',
				},
			];
		}
		const range = field.custom && "range" in field.custom ? field.custom.range : undefined;
		const ratio = field.customRatio;
		if (!range && !ratio) return [];
		const values = (field.values ?? []) as readonly (string | number)[];
		const custom = (value: unknown) =>
			(!!range && customSizeError(range, value) === null) ||
			(!!ratio && typedRatioError(ratio, value) === null);
		return [
			{
				id: `toapis ${page.models.join(", ")} ${field.wire}`,
				model: page.models[0],
				models: page.models,
				operations: ["text-to-image", "reference-image-edit", "sequential-image-set"],
				source: "catalog",
				schemaSha256: page.markdownSha256,
				field: field.wire,
				constructs: [],
				quote: field.quote.quote,
				values,
				check: (value) =>
					values.includes(value as string) || custom(value)
						? null
						: range
							? "is neither a listed value nor a WIDTHxHEIGHT within the page's range"
							: "is neither a listed value nor a W:H ratio within the page's range",
			},
		];
	}),
);

export const toapisRules: readonly ReviewedRule[] = [
	...fieldRules,
	...geminiSafetyRules.values(),
	seedreamSearchRule,
	...sequentialRules,
];
