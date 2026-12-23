import {
	currentNanoEvidence,
	isNanoContinuationKey,
} from "../../../../src/lib/server/providers/toapis/nano-evidence";
import { qualifiedClasses } from "../../../../src/lib/shared/media-catalog/eligibility";
import { geminiOutput } from "../../../../src/lib/shared/media-catalog/gemini-output";
import {
	geminiSafety,
	geminiThresholds,
} from "../../../../src/lib/shared/media-catalog/gemini-safety";
import { geminiThinking } from "../../../../src/lib/shared/media-catalog/gemini-thinking";
import { manyReferencesClass } from "../../../../src/lib/shared/media-catalog/review-evidence";
import { gemini31FlashOfficialPage } from "../../../../src/lib/shared/media-catalog/toapis/gemini-3.1-flash-official";
import type { Key } from "../../assignment";
import type { DerivedOption, DerivedRow } from "../../derive";
import type { Offered } from "../../verified";

// Jobs offers this choice outside the derived fields. Only the server supplies the wire ID.
export function nanoContinuationCoverage(key: Key, row: DerivedRow, option: DerivedOption) {
	if (
		option.field !== "previous_task_id" ||
		option.kind !== "construct" ||
		!isNanoContinuationKey(key)
	)
		return;
	const pins = currentNanoEvidence();
	if (!pins || row.catalog !== pins.generation)
		return { state: "pending", reason: "continuation evidence is stale" } as const;
	return key.operation === "text-to-image"
		? ({ state: "verified", reason: "Continue from a completed job" } as const)
		: ({ state: "pending", reason: "continuation with local reference files is pending" } as const);
}

// The general list and the model-specific note disagree on the same line of one guide.
export function flashLevelDispute(key: Key, field: string) {
	const page = gemini31FlashOfficialPage;
	if (
		field !== geminiThinking.level ||
		!page.models.includes(key.model) ||
		key.route !== "POST /v1/images/generations" ||
		(key.operation !== "text-to-image" && key.operation !== "reference-image-edit")
	)
		return;
	const source = page.fields.find(({ wire }) => wire === field)?.quote;
	if (source?.line !== 177) throw new Error("Missing Flash thinking level evidence");
	return {
		values: '"LOW", "MEDIUM"',
		state: "unknown",
		question: 8,
		reason: "the guide lists LOW and MEDIUM but names only MINIMAL and HIGH for Flash",
		evidence: `${page.url}.md (sha256 ${page.markdownSha256}) line ${source.line}, reviewed ${page.accessed}: "${source.quote}"`,
	} as const;
}

// A method is reachable only if at least one supported threshold can reveal it.
export function geminiSafetyGap(
	{ field, domain }: DerivedOption,
	offered: Record<string, Offered> | undefined,
) {
	const category = geminiSafety.find(
		({ threshold, method }) => field === threshold || field === method,
	);
	if (!category) return;
	const choice = offered?.[field];
	if (
		choice &&
		(!("values" in choice) ||
			choice.custom ||
			choice.values.some((value) => typeof value !== "string" || !domain.values?.includes(value)))
	)
		return "composer offers unsupported category settings";
	if (field !== category.method) return;
	const threshold = offered?.[category.threshold];
	if (
		!threshold ||
		!("values" in threshold) ||
		!geminiThresholds.some((value) => threshold.values.includes(value))
	)
		return "a method requires a threshold for the same category";
}

// A wider control can offer a disputed level or a budget outside the integer contract.
export function geminiThinkingGap({ field, domain }: DerivedOption, choice: Offered | undefined) {
	if (!choice) return;
	if (
		field === geminiThinking.level &&
		(!("values" in choice) ||
			choice.custom ||
			choice.values.some((value) => typeof value !== "string" || !domain.values?.includes(value)))
	)
		return "composer offers unsupported thinking levels";
	if (
		field === geminiThinking.budget &&
		(!("minimum" in choice) ||
			choice.decimal ||
			choice.minimum !== domain.minimum ||
			choice.maximum !== domain.maximum)
	)
		return "composer does not offer the documented whole-number thinking budget";
}

// The guides document an integer for JPEG only. Siluet's control range is not a provider bound.
export function geminiQualityCoverage(field: string, offered: Record<string, Offered> | undefined) {
	if (field !== geminiOutput.quality) return;
	const values = "JPEG only";
	const mime = offered?.[geminiOutput.mime];
	const quality = offered?.[geminiOutput.quality];
	if (!mime || !("values" in mime) || !mime.values.includes("image/jpeg"))
		return {
			values,
			state: "pending",
			reason: "JPEG quality requires the JPEG output format",
		} as const;
	if (
		!quality ||
		!("minimum" in quality) ||
		quality.decimal ||
		quality.minimum !== 0 ||
		quality.maximum !== 100
	)
		return {
			values,
			state: "pending",
			reason: "composer does not offer whole-number JPEG quality from 0 to 100",
		} as const;
	return {
		values,
		state: "unknown",
		question: 11,
		reason: "JPEG quality range and default not documented",
	} as const;
}

/** Seedance 2.5's generation/edit and Mini's reference inputs. */
const toapisVideoClasses = [
	"prompt",
	// G11a Wan 3.0 negative prompt on Standard (toapis-wan30-d2.qualification.test.ts and toapis-wan30.spec.ts).
	"free text",
	"enum",
	"integer",
	// Gemini Omni Flash text and Kling v3 text, start and pair.
	"number",
	// Hailuo 02 text, with three independently optional Boolean children.
	"nested object",
	"boolean",
	"frames",
	"source video",
	// M1b and M2 cover Standard Seedance 2.5 edits with optional AAC-LC.
	"local source video (MP4)",
	"image references",
	// G11c HappyWan Standard exercises 11 images with WAV and 50 with MP3.
	manyReferencesClass,
	"reference video",
	// M3 covers local MP4 references on Seedance 2 Mini.
	"local reference video (MP4)",
	// G11c covers public image and audio references. W1 and S2 cover the Mini WAV slot.
	"reference audio",
	"local audio (WAV)",
	// G11b Mini Starting frame. The D2 and built-app mini-local-frame tests exercise both formats.
	"local frames",
];

export const toapisCoverage = {
	name: "ToAPIs",
	manyReferencesSlice: "G10b",
	imageClasses: () => qualifiedClasses(undefined, "toapis"),
	videoClasses: () => toapisVideoClasses,
	localKinds: {
		// D11 defers local single-frame GIF for the ToAPIs image family.
		image: ["local WebP"],
		video: [
			"local frames",
			"local audio (WAV)",
			"local source video (MP4)",
			"local reference video (MP4)",
		],
	},
	/** A model's operations can have different typed descriptors. */
	indexRows(rows: readonly DerivedRow[]) {
		const byOperation = new Map<string, DerivedRow>();
		for (const row of rows)
			for (const operation of row.operations)
				byOperation.set(`${row.model} ${row.route} ${operation}`, row);
		return ({ model, route, operation }: Key) => byOperation.get(`${model} ${route} ${operation}`);
	},
};
