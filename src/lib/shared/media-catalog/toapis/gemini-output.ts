import { canonicalJson } from "../canonical";
import { geminiMimeTypes, geminiOutput } from "../gemini-output";
import type { AdmittedPage, DescriptorField, PageCombination } from "./descriptor";

// Each page has the same two lines four lines apart. The quality range is Siluet's.
export function outputFields(line: number): DescriptorField[] {
	return [
		{
			wire: geminiOutput.mime,
			kind: "enum",
			quote: { line, quote: "Options: `image/png`, `image/jpeg`, `image/webp`" },
			values: geminiMimeTypes,
			preselect: "image/png",
		},
		{
			wire: geminiOutput.quality,
			kind: "integer",
			quote: { line: line + 4, quote: "Compression quality (JPEG only)" },
			min: 0,
			max: 100,
			optional: true,
		},
	];
}

export function jpegOnly(line: number): PageCombination[] {
	return ["image/png", "image/webp"].map((format) => ({
		when: { [geminiOutput.mime]: format },
		refuses: { [geminiOutput.quality]: [{ any: true }] },
		quote: { line, quote: "Compression quality (JPEG only)" },
	}));
}

// G10. Revalidate each exact guide before allowing changes to the nested format or safety settings.
export const geminiGuidePins = new Map([
	[
		"gemini-2.5-flash-image-official",
		{
			digest: "d45eb6eab3249276a07d6a6d694d88b5ab545dc10c1c195d4838851dc6452254",
			page: "gemini-2.5-flash-official",
			line: 130,
			safetyLine: 136,
		},
	],
	[
		"gemini-3-pro-image-official",
		{
			digest: "0135fb6feaa60c4b1724d98299e374d95836c2d8033a467d17d511b55485097e",
			page: "gemini-3-pro-image-official",
			line: 156,
			safetyLine: 180,
		},
	],
	[
		"gemini-3.1-flash-image-official",
		{
			digest: "6de977fb52a139f8413f60f2a7365569a934edbffb8590c4670990129cc8f10e",
			page: "gemini-3.1-flash-official",
			line: 153,
			safetyLine: 179,
		},
	],
	[
		"gemini-nano-banana-2.1-official",
		{
			digest: "0c3ea44e12d130484c9970d174178580fc6354153af44f074d663b47a3b0657f",
			page: "gemini-nano-banana-2.1-official",
			line: 176,
			safetyLine: 136,
		},
	],
]);

export function outputPage(model: string, operation: string, digest: string) {
	return (
		(operation === "text-to-image" || operation === "reference-image-edit") &&
		geminiGuidePins.get(model)?.digest === digest
	);
}

export function checkOutputFields(
	page: AdmittedPage,
	model: string,
	operation: string,
	fields: DescriptorField[],
) {
	const pin = geminiGuidePins.get(model);
	const output = fields.filter(
		({ wire }) => wire === geminiOutput.mime || wire === geminiOutput.quality,
	);
	if (!pin && !output.length) return;
	const pairs = page.combinations.filter(
		({ when, refuses }) =>
			Object.hasOwn(when, geminiOutput.mime) || Object.hasOwn(refuses, geminiOutput.quality),
	);
	if (
		!pin ||
		!page.models.includes(model) ||
		!outputPage(model, operation, page.markdownSha256) ||
		page.url !== `https://docs.toapis.com/docs/en/api-reference/images/${pin.page}/generation` ||
		canonicalJson(output) !== canonicalJson(outputFields(pin.line)) ||
		canonicalJson(pairs) !== canonicalJson(jpegOnly(pin.line + 4))
	)
		throw new Error(`Revalidate image output evidence for ${model} ${operation}.`);
}

export function validOutputOptions(value: unknown) {
	if (
		!value ||
		typeof value !== "object" ||
		Array.isArray(value) ||
		!("mimeType" in value) ||
		!Object.hasOwn(value, "mimeType") ||
		!geminiMimeTypes.some((type) => type === value.mimeType)
	)
		return false;
	if (!Object.hasOwn(value, "compressionQuality")) return Object.keys(value).length === 1;
	if (
		value.mimeType !== "image/jpeg" ||
		Object.keys(value).length !== 2 ||
		!("compressionQuality" in value)
	)
		return false;
	const quality = value.compressionQuality;
	return typeof quality === "number" && Number.isInteger(quality) && quality >= 0 && quality <= 100;
}
