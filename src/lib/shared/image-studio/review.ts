import { applySpans, urlSpans } from "../diagnostics/patterns";
import { expectedImageType, statedImageType } from "../media-catalog/formats";
import type { QueueField, StatedType } from "../media-catalog/queue-row";
import type { PricingProvider } from "../pricing/feeds";
import type { ReviewPricingInput } from "./review-price";
import type { SeedreamOperation } from "./seedream";
import { seedream3kSquareDefault } from "./seedream-options";

export type ReviewOperation = SeedreamOperation;

export type ReviewReference =
	| Readonly<{ kind: "file"; file: Pick<File, "name"> }>
	| Readonly<{ kind: "url"; url: string; hostname: string }>;

type ReviewInput = Readonly<{
	provider: PricingProvider;
	operation: ReviewOperation;
	references: readonly ReviewReference[];
	/** The output format the request sends verbatim, when the model has the option. */
	outputFormat?: string;
	/** The type the provider documents for a row without a format option. */
	stated?: StatedType;
	fields?: readonly QueueField[];
}>;

// A background removal may omit its prompt.
type ImageFields = Readonly<
	{
		prompt?: string;
		metadata?: Readonly<Record<string, unknown>>;
		image_urls?: readonly string[];
		reference_image_urls?: readonly string[];
	} & Record<string, unknown>
>;

type WireBody =
	| Readonly<{ model: string; input: ImageFields }>
	| (Readonly<{ model: string; input?: never }> & ImageFields);

type WireRequest = Readonly<{
	method: string;
	url: string;
	body: WireBody;
}>;

/** Review's request preview hides every link in prompt text (SPEC-diagnostics, item 4). */
export const redactPrompt = (prompt: string) =>
	applySpans(
		prompt,
		urlSpans(prompt).map((span) => ({ ...span, label: "[URL hidden]" })),
	);

function safeTextFields(body: ImageFields, fields: readonly QueueField[]) {
	const safe: Record<string, unknown> = {};
	let metadata: Record<string, unknown> | undefined;
	for (const { wire, kind } of fields) {
		if (kind !== "free-text") continue;
		if (wire.startsWith("metadata.")) {
			const name = wire.slice("metadata.".length);
			const value = body.metadata?.[name];
			if (typeof value === "string") {
				metadata ??= { ...body.metadata };
				metadata[name] = redactPrompt(value);
			}
		} else if (typeof body[wire] === "string") safe[wire] = redactPrompt(body[wire]);
	}
	if (metadata) safe.metadata = metadata;
	return safe;
}

/** Build the presentation from the validated wire request before it receives any credentials. */
export function createImageReview(
	{ provider, operation, references, outputFormat, stated, fields: optionsFields }: ReviewInput,
	request: WireRequest,
) {
	const { model } = request.body;
	let fields: ImageFields;
	if (request.body.input === undefined) {
		const { model: _model, ...options } = request.body;
		fields = options;
	} else {
		fields = request.body.input;
	}
	// Guide URLs (G6b) are media, like image_urls: redacted by slot and never priced as options.
	const { prompt, image_urls: urls, reference_image_urls: guides, ...options } = fields;
	const slot = (index: number) =>
		references[index]?.kind === "file" ? "[local image]" : "[remote URL hidden]";
	const offset = urls?.length ?? 0;
	const safeFields: ImageFields = {
		...fields,
		...(optionsFields && safeTextFields(fields, optionsFields)),
		...(prompt !== undefined && { prompt: redactPrompt(prompt) }),
		...(urls && { image_urls: urls.map((_, index) => slot(index)) }),
		...(guides && { reference_image_urls: guides.map((_, index) => slot(offset + index)) }),
	};
	const body = request.body.input ? { model, input: safeFields } : { model, ...safeFields };
	const pricing: ReviewPricingInput = {
		provider,
		operation,
		model,
		options,
		sourceCount: urls?.length ?? 0,
	};
	const sources = references.map((source) => ({
		kind: source.kind,
		label:
			source.kind === "file"
				? source.file.name.split(/[\\/]/).at(-1) || "Unnamed image"
				: source.hostname,
	}));
	return {
		pricing,
		sources,
		framing:
			provider === "toapis" &&
			model === "doubao-seedream-5-5" &&
			options.size === "3K" &&
			options.aspect_ratio === undefined
				? seedream3kSquareDefault
				: undefined,
		outgoing: { method: request.method, url: request.url, body },
		/** The type Gallery expects to verify, or null when the provider chooses it. */
		expected: expectedImageType(outputFormat, { provider, model }),
		/** The type the provider documents where the request sends no format, or null. */
		stated: outputFormat === undefined && stated ? statedImageType(stated) : null,
	};
}

export type ImageReviewData = ReturnType<typeof createImageReview>;
