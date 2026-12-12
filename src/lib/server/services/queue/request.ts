import {
	duplicateReferenceSlots,
	parseReferenceUrl,
	type RemoteReference,
	referenceCap,
} from "../../../shared/image-studio/references";
import { buildSeedreamRequest, validateSeedreamDraft } from "../../../shared/image-studio/seedream";
import {
	poyoAspectRatios,
	seedreamBackgrounds,
	seedreamResolutions,
	toapisSeedreamResolutions,
} from "../../../shared/image-studio/seedream-options";
import { buildZImageRequest, validateZImageDraft } from "../../../shared/image-studio/z-image";
import {
	type ReleasedImageOperation,
	releasedProviders,
	resolveOperationKey,
} from "../../../shared/media-catalog/registry";

function record(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function member<T extends string>(value: unknown, choices: readonly T[]): value is T {
	return choices.some((choice) => choice === value);
}

function dimension(value: unknown): value is number | undefined {
	return value === undefined || (typeof value === "number" && Number.isSafeInteger(value));
}

const draftFields = ["operation", "provider", "prompt", "references", "options"];
const optionFields = [
	"aspectRatio",
	"background",
	"resolution",
	"outputFormat",
	"sizeMode",
	"width",
	"height",
	"watermark",
	"promptOptimization",
	"toapisRatio",
];

function within(value: unknown, minimum: number, maximum: number): value is number {
	return (
		typeof value === "number" && Number.isInteger(value) && value >= minimum && value <= maximum
	);
}

export type LiveRequest = {
	count: number;
	retryLimit: number;
	replayOnly: boolean;
	entry: ReleasedImageOperation;
	input: Parameters<typeof buildSeedreamRequest>[0] | Parameters<typeof buildZImageRequest>[0];
	request: ReturnType<typeof buildSeedreamRequest | typeof buildZImageRequest>;
	acceptUnknown: boolean;
	token: unknown;
};

export function parseQueueRequest(
	value: unknown,
	action: "review" | "submit" = "review",
): LiveRequest | null {
	if (
		!record(value) ||
		!within(value.count, 1, 5) ||
		!within(value.retryLimit, 0, 3) ||
		typeof value.acceptUnknown !== "boolean" ||
		Object.keys(value).some(
			(key) =>
				!["draft", "operationKey", "count", "retryLimit", "acceptUnknown", "token"].includes(key),
		)
	)
		return null;
	const draft = value.draft;
	const selected = resolveOperationKey(value.operationKey);
	if (selected?.modelId === "z-image") {
		if (value.count !== 1 || value.retryLimit !== 0) return null;
		const result = validateZImageDraft(draft);
		if (!result.ok || result.input.operation !== selected.mode) return null;
		return {
			count: 1,
			retryLimit: 0,
			replayOnly: false,
			entry: selected,
			input: result.input,
			request: buildZImageRequest(result.input),
			acceptUnknown: value.acceptUnknown,
			token: value.token,
		};
	}
	if (
		!record(draft) ||
		(draft.operation !== "generate" && draft.operation !== "edit") ||
		!member(draft.provider, releasedProviders) ||
		typeof draft.prompt !== "string" ||
		!Array.isArray(draft.references)
	)
		return null;
	const options = draft.options;
	if (
		!record(options) ||
		!member(options.aspectRatio, [...poyoAspectRatios, "auto"] as const) ||
		!member(options.background, seedreamBackgrounds) ||
		!member(options.resolution, toapisSeedreamResolutions) ||
		(draft.provider === "poyo" && !member(options.resolution, seedreamResolutions)) ||
		// The draft validation below checks it against the provider's offered formats.
		typeof options.outputFormat !== "string" ||
		(options.toapisRatio !== undefined && !member(options.toapisRatio, poyoAspectRatios)) ||
		!member(options.sizeMode, ["tier", "pixels", "preset", "resolution"] as const) ||
		(options.promptOptimization !== undefined && options.promptOptimization !== "standard") ||
		typeof options.watermark !== "boolean"
	)
		return null;
	// Before operation keys, generation discarded unrecognized draft and option fields.
	const replayOnly =
		Object.keys(draft).some((key) => !draftFields.includes(key)) ||
		Object.keys(options).some((key) => !optionFields.includes(key));
	if (
		replayOnly &&
		(value.count !== 1 ||
			value.retryLimit !== 0 ||
			action !== "submit" ||
			draft.operation !== "generate" ||
			"operationKey" in value ||
			typeof value.token !== "string")
	)
		return null;
	const references: RemoteReference[] = [];
	if (draft.operation === "edit") {
		if (draft.references.length < 1 || draft.references.length > referenceCap) return null;
		for (const reference of draft.references as unknown[]) {
			if (
				!record(reference) ||
				reference.kind !== "url" ||
				typeof reference.url !== "string" ||
				(reference.hostname !== undefined && typeof reference.hostname !== "string") ||
				Object.keys(reference).some((key) => !["kind", "url", "hostname"].includes(key))
			)
				return null;
			const parsed = parseReferenceUrl(reference.url);
			if (!parsed) return null;
			references.push(parsed);
		}
		if (duplicateReferenceSlots(references)) return null;
	} else if (draft.references.length !== 0) {
		return null;
	}
	const pixels = draft.provider === "toapis" && options.sizeMode === "pixels";
	const width = pixels ? options.width : undefined;
	const height = pixels ? options.height : undefined;
	if (!dimension(width) || !dimension(height)) return null;
	const validation = validateSeedreamDraft(
		{
			provider: draft.provider,
			operation: draft.operation,
			prompt: draft.prompt,
			references,
			options: {
				aspectRatio: options.aspectRatio,
				...(options.toapisRatio !== undefined && { toapisRatio: options.toapisRatio }),
				background: options.background,
				resolution: options.resolution,
				outputFormat: options.outputFormat,
				sizeMode: options.sizeMode,
				width,
				height,
				watermark: options.watermark,
				promptOptimization: options.promptOptimization,
			},
		},
		releasedProviders,
		action === "submit" && typeof value.token === "string",
	);
	if (!validation.ok) return null;
	const { entry, input } = validation;
	// Older Reviews carry only the Seedream provider and draft mode.
	if ("operationKey" in value && selected !== entry) return null;
	return {
		replayOnly: replayOnly || validation.replayOnly === true,
		entry,
		input,
		request: buildSeedreamRequest(input, (reference) => {
			if (reference.kind !== "url") throw new Error("Live edits require a URL reference.");
			return reference.url;
		}),
		count: value.count,
		retryLimit: value.retryLimit,
		acceptUnknown: value.acceptUnknown,
		token: value.token,
	};
}
