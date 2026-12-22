import type { ProviderConnectionStatus } from "../providers/connections";
import { grouped } from "../text";
import { editDisclosure } from "./edit-disclosure";
import { parseReferenceUrl, publicReferenceUrlError, type RemoteReference } from "./references";

export const zImagePromptCharacters = 1000;
export const zImagePromptHint = `1–${grouped(zImagePromptCharacters)} characters`;
export const zImageSizes = ["1:1", "4:3", "3:4", "16:9", "9:16"] as const;
type Size = (typeof zImageSizes)[number];
type Operation = "generate" | "edit";

export type ZImageDraft = {
	provider: "poyo";
	operation: Operation;
	prompt: string;
	options: { size?: Size };
	references: RemoteReference[];
};

export function createZImageDraft(operation: Operation, prompt = ""): ZImageDraft {
	return {
		provider: "poyo",
		operation,
		prompt,
		options: operation === "generate" ? { size: "1:1" } : {},
		references: [],
	};
}

export function zImageEligible(status: ProviderConnectionStatus) {
	return status.id === "poyo" && status.state === "connected";
}

const fixedDisclosure =
	"Queue sends enable_safety_checker: false to Poyo.ai. The REST API documents this setting. Whether Z-Image accepts or honors it is unverified.";

export function zImageDisclosure(operation: Operation): readonly string[] {
	return operation === "edit" ? [fixedDisclosure, ...editDisclosure("poyo")] : [fixedDisclosure];
}

type ReviewedInput = { provider: "poyo"; model: "z-image"; prompt: string } & (
	| { operation: "generate"; size: Size; references: [] }
	| { operation: "edit"; size?: Size; references: [RemoteReference] }
);

type Validation =
	| { ok: true; input: ReviewedInput }
	| {
			ok: false;
			errors: Partial<Record<"provider" | "prompt" | "size" | "references" | "draft", string>>;
	  };

function fields(value: unknown, allowed: readonly string[]): value is Record<string, unknown> {
	return (
		typeof value === "object" &&
		value !== null &&
		(Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) &&
		Object.keys(value).every((key) => allowed.includes(key))
	);
}

/** The trimmed prompt, or null when it is blank or too long. */
function promptOf(text: string) {
	const prompt = text.trim();
	return prompt && Array.from(prompt).length <= zImagePromptCharacters ? prompt : null;
}
const promptError = `Use ${zImagePromptHint} for Z-Image.`;

/** The composer already has a typed draft. Check its values without shipping the wire parser. */
export function checkZImageFields(draft: ZImageDraft): Validation {
	const { operation, options, references } = draft;
	const { size } = options;
	const prompt = promptOf(draft.prompt);
	if (!prompt) return { ok: false, errors: { prompt: promptError } };
	const base = { provider: "poyo", model: "z-image", prompt } as const;
	if (operation === "generate")
		return size
			? { ok: true, input: { ...base, operation, size, references: [] } }
			: { ok: false, errors: { size: "Choose a supported Z-Image aspect ratio." } };
	const parsed = references[0] && parseReferenceUrl(references[0].url);
	if (!parsed) return { ok: false, errors: { references: publicReferenceUrlError } };
	return { ok: true, input: { ...base, operation, ...(size && { size }), references: [parsed] } };
}

/** The POST decoders check the untrusted envelope before the values the composer checks. */
export function validateZImageDraft(value: unknown): Validation {
	if (
		!fields(value, ["provider", "operation", "prompt", "options", "references"]) ||
		(value.operation !== "generate" && value.operation !== "edit")
	)
		return { ok: false, errors: { draft: "Choose a Z-Image operation." } };
	if (value.provider !== "poyo")
		return { ok: false, errors: { provider: "Choose Poyo.ai for Z-Image." } };
	const prompt = typeof value.prompt === "string" ? value.prompt : "";
	if (!promptOf(prompt)) return { ok: false, errors: { prompt: promptError } };
	const { operation, options, references } = value;
	if (!fields(options, ["size"]))
		return { ok: false, errors: { size: "Use only a Z-Image size option." } };
	const size = zImageSizes.find((ratio) => ratio === options.size);
	if (!size && Object.hasOwn(options, "size"))
		return { ok: false, errors: { size: "Choose a supported Z-Image aspect ratio." } };
	const draft = { provider: value.provider, prompt, options: size ? { size } : {} } as const;
	if (operation === "generate") {
		const checked = checkZImageFields({ ...draft, operation, references: [] });
		if (checked.ok && (!Array.isArray(references) || references.length !== 0))
			return { ok: false, errors: { references: "Remove references to create an image." } };
		return checked;
	}
	const reference: unknown =
		Array.isArray(references) && references.length === 1 ? references[0] : null;
	if (
		!fields(reference, ["kind", "url", "hostname"]) ||
		reference.kind !== "url" ||
		typeof reference.url !== "string" ||
		(reference.hostname !== undefined && typeof reference.hostname !== "string")
	)
		return { ok: false, errors: { references: "Provide one public image URL." } };
	const { url } = reference;
	return checkZImageFields({
		...draft,
		operation,
		references: [{ kind: "url", url, hostname: "" }],
	});
}

export function buildZImageRequest(input: ReviewedInput) {
	return {
		method: "POST",
		url: "https://api.poyo.ai/api/generate/submit",
		body: {
			model: input.model,
			input: {
				prompt: input.prompt,
				...(input.size && { size: input.size }),
				...(input.operation === "edit" && { image_urls: [input.references[0].url] }),
				enable_safety_checker: false,
			},
		},
	} as const;
}
