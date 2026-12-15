import { applySpans, urlSpans } from "../diagnostics/patterns";
import { expectedImageType, statedImageType } from "../media-catalog/formats";
import type { StatedType } from "../media-catalog/queue-row";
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
}>;

// A background removal may omit its prompt.
export type ImageFields = Readonly<
	{
		prompt?: string;
		metadata?: Readonly<Record<string, unknown>>;
		image_urls?: readonly string[];
		reference_image_urls?: readonly string[];
		kling_elements?: readonly { element_input_urls: readonly string[] }[];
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

/** Both previews number media in upload order. Never copy other fields from an element. */
export function mapPreviewMedia(
	{ image_urls, reference_image_urls, kling_elements }: ImageFields,
	label: (position: number, value: string) => string,
) {
	let position = 0;
	const replace = (url: string) => label(++position, url);
	return {
		...(image_urls && { image_urls: image_urls.map(replace) }),
		...(kling_elements && {
			kling_elements: kling_elements.map((group) => ({
				element_input_urls: group.element_input_urls.map(replace),
			})),
		}),
		...(reference_image_urls && { reference_image_urls: reference_image_urls.map(replace) }),
	};
}

/** Build the presentation from the validated wire request before it receives any credentials. */
export function createImageReview(
	{ provider, operation, references, outputFormat, stated }: ReviewInput,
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
	const {
		prompt,
		image_urls: urls,
		reference_image_urls: guides,
		kling_elements: elements,
		...options
	} = fields;
	const metadata = fields.metadata && { ...fields.metadata };
	if (metadata)
		for (const key of ["negative_prompt", "systemInstruction"])
			if (typeof metadata[key] === "string") metadata[key] = redactPrompt(metadata[key]);
	const safeFields: ImageFields = {
		...fields,
		...(prompt !== undefined && { prompt: redactPrompt(prompt) }),
		...(metadata && { metadata }),
		...mapPreviewMedia(
			{ image_urls: urls, reference_image_urls: guides, kling_elements: elements },
			(position) =>
				references[position - 1]?.kind === "file" ? "[local image]" : "[remote URL hidden]",
		),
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
