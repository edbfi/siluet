// G10. Generation pages pinned 2026-12-09 under docs.toapis.com/docs/en/api-reference/images/
// gemini-2.5-flash-official 87–103, 202–208, gemini-3-pro-image-official 95–111, 246–252,
// gemini-3.1-flash-official 90–106, 245–251. All three link the shared image task status guide.
// Thinking levels and legacy budgets: 3 Pro 162–178, 3.1 Flash 159–177 (only Minimal and High
// supported), gemini-nano-banana-2.1-official 182–198, 251–261 and 271–279.
import type { DerivedRows } from "../../src/lib/server/services/queue/derived";
import { geminiThinking } from "../../src/lib/shared/media-catalog/gemini-thinking";
import type { ToapisImageRow } from "../../src/lib/shared/media-catalog/queue-row";

export const samplingRepresentative = "gemini-3.1-flash-image-official";
const flash25 = "gemini-2.5-flash-image-official";
export const samplingModels = [
	samplingRepresentative,
	flash25,
	"gemini-3-pro-image-official",
] as const;

const nano = "gemini-nano-banana-2.1-official";
export const geminiOutputModels = [...samplingModels, nano] as const;

type Sampling = { temperature?: number; topP?: number };
type Output = { mimeType: string; compressionQuality?: number };
type Thinking = "HIGH" | "MINIMAL" | "LOW" | "MEDIUM" | number;

// Exercise the representative's recovery cases with High. Omit thinking on the prior PNG default.
export function geminiRecordings(model: string) {
	const fourLevels = model === "gemini-3-pro-image-official" || model === nano;
	const supportsThinking = fourLevels || model === samplingRepresentative;
	const pair = (
		selection: Sampling,
		output: Output,
		thinking?: Thinking,
		priorDefault = false,
	) => ({
		selection: model === nano ? {} : selection,
		output,
		thinking: supportsThinking ? thinking : undefined,
		priorDefault,
	});
	return [
		pair(
			{ temperature: 0.12345, topP: 0.67891 },
			{ mimeType: "image/jpeg", compressionQuality: 83 },
			"HIGH",
		),
		pair({ temperature: 0 }, { mimeType: "image/jpeg", compressionQuality: 0 }, 0),
		pair({ topP: 1 }, { mimeType: "image/jpeg", compressionQuality: 100 }, 24576),
		pair({}, { mimeType: "image/jpeg" }, "MINIMAL"),
		pair({ temperature: 2, topP: 0 }, { mimeType: "image/webp" }, fourLevels ? "LOW" : undefined),
		pair(
			{ temperature: 1, topP: 0.95 },
			{ mimeType: "image/png" },
			fourLevels ? "MEDIUM" : undefined,
		),
		...(supportsThinking ? [pair({}, { mimeType: "image/png" }, undefined, true)] : []),
	];
}

export function samplingRequest(
	model: string,
	selection: Sampling,
	output: Output = { mimeType: "image/png" },
	thinking?: Thinking,
) {
	const metadata = {
		...(model !== flash25 && { resolution: "4K", grounding: "none" }),
		...selection,
	};
	const thinkingConfig =
		typeof thinking === "number" ? { thinkingBudget: thinking } : { thinkingLevel: thinking };
	return {
		options: {
			...Object.fromEntries(
				Object.entries(metadata).map(([field, value]) => [`metadata.${field}`, value]),
			),
			"metadata.imageOutputOptions.mimeType": output.mimeType,
			...(output.compressionQuality !== undefined && {
				"metadata.imageOutputOptions.compressionQuality": output.compressionQuality,
			}),
			...(thinking !== undefined && {
				[typeof thinking === "number" ? geminiThinking.budget : geminiThinking.level]: thinking,
			}),
		},
		wire: {
			metadata: {
				...metadata,
				imageOutputOptions: output,
				...(thinking !== undefined && { thinkingConfig }),
			},
		},
	};
}

export function invalidThinking(model: string): Record<string, string | number>[] {
	const { level, budget } = geminiThinking;
	if (model === flash25) return [{ [level]: "HIGH" }, { [budget]: 0 }];
	return [
		{ [level]: "HIGH", [budget]: 0 },
		{ [level]: "high" },
		{ "metadata.thinkingConfig": "HIGH" },
		{ "metadata.thinkingBudget": 0 },
		{ [budget]: "0" },
		{ [budget]: -1 },
		{ [budget]: 0.5 },
		{ [budget]: 24577 },
		{ "metadata.thinkingConfig.includeThoughts": 1 },
		...(model === samplingRepresentative ? [{ [level]: "LOW" }, { [level]: "MEDIUM" }] : []),
	];
}

export function beforeThinking(row: ToapisImageRow): ToapisImageRow {
	const { level, budget } = geminiThinking;
	return {
		...row,
		fields: row.fields.filter(({ wire }) => wire !== level && wire !== budget),
		combinations: row.combinations.filter(
			({ when }) => !Object.hasOwn(when, level) && !Object.hasOwn(when, budget),
		),
	};
}

/** Withdraw one nested rule, leaving the row and its signed wording intact. */
export function withdrawGeminiRule(
	rows: DerivedRows,
	withdrawn: () => boolean,
	field: "thinkingConfig" | "safetySettings" = "thinkingConfig",
): DerivedRows {
	return {
		...rows,
		schemas: (key) => {
			const schemas = rows.schemas(key);
			if (!withdrawn()) return schemas;
			if (!schemas || !("metadata" in schemas)) throw new Error("Missing Gemini schemas");
			const copy = structuredClone(schemas);
			const fields = copy.metadata.catalog.schema.properties as Record<string, unknown>;
			if (!Object.hasOwn(fields, field)) throw new Error(`Missing ${field} rule`);
			delete fields[field];
			return copy;
		},
	};
}
