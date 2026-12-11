import { offersBriaGif } from "../../src/lib/shared/image-studio/bria-gif";
import { isBriaWebpKey, isQwenWebpKey } from "../../src/lib/shared/image-studio/local-webp";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import { toapisAdmittedPages } from "../../src/lib/shared/media-catalog/toapis/descriptors";
import type { CoverageItem } from "./coverage";
import { pinned } from "./derive";
import catalog from "./sources/poyo-c7d4ccd.json";

type Format = "WebP" | "GIF";
type InputQuote = {
	slot: string;
	format: Format;
	quote: string;
	digest: string;
	unsupported?: true;
};
const formats = ["WebP", "GIF"] as const;
const images = new Set([
	"image-background-removal",
	"image-translation",
	"reference-image-edit",
	"mask-image-edit",
	"image-to-svg",
	"reference-guided-text-to-svg",
	"reference-guided-long-image-generation",
	"image-layer-decomposition",
	"image-to-gif",
	"markup-guided-image-edit",
]);
const frames = new Set(["first-frame-to-video", "first-and-last-frame-to-video", "image-to-video"]);
const imageInputOperations = new Set([
	...images,
	...frames,
	"image-and-motion-video-to-video",
	"image-and-driving-audio-to-avatar-video",
]);
const catalogById = new Map(catalog.entries.map((entry) => [entry.model_id, entry.input_schema]));

function quotedFormats(
	slot: string,
	quotes: readonly (string | undefined)[],
	digest: string,
): InputQuote[] {
	return formats.flatMap((format) => {
		const quote = quotes.find((line) => line && new RegExp(`\\b${format}\\b`, "i").test(line));
		if (!quote) return [];
		const excluded = new RegExp(
			`\\b${format}(?:/\\w+)? (?:is )?(?:unsupported|not supported)\\b`,
			"i",
		);
		return [
			{ slot, format, quote, digest, ...(excluded.test(quote) && { unsupported: true as const }) },
		];
	});
}

function poyoQuotes(item: CoverageItem) {
	const { model, operation } = item;
	const api = pinned.models[model];
	const schemas = [
		{
			schema: catalogById.get(model),
			digest:
				(catalogById.has(model) && Bun.SHA256.hash(canonicalJson(catalogById.get(model)), "hex")) ||
				"",
		},
		...(api ? [{ schema: pinned.schemas[api.input], digest: api.input }] : []),
	];
	const result = new Map<string, InputQuote>();
	const referenceMode = ["reference-to-video", "image-reference-to-video"].includes(operation);
	const referenceWire = schemas.some(({ schema }) =>
		Object.hasOwn(schema?.properties ?? {}, "reference_image_urls"),
	)
		? "reference_image_urls"
		: "image_urls";
	const slots = [
		...(imageInputOperations.has(operation) ? ["image_urls"] : []),
		...(referenceMode ? [referenceWire] : []),
		...(operation === "mask-image-edit" ? ["mask_url"] : []),
		...(operation === "reference-guided-long-image-generation"
			? ["style_image_url", "subject_image_url"]
			: []),
	];
	for (const { schema, digest } of schemas) {
		const properties = schema?.properties as
			| Record<string, { description?: string; items?: { description?: string } }>
			| undefined;
		for (const slot of slots) {
			const field = properties?.[slot];
			for (const item of quotedFormats(
				slot,
				[field?.description, field?.items?.description],
				digest,
			))
				result.set(`${slot} ${item.format}`, item);
		}
	}
	return [...result.values()];
}

function toapisQuotes(item: CoverageItem) {
	const { model, operation } = item;
	if (model === "seedance-2-mini") {
		const slot =
			frames.has(operation) ||
			operation === "image-reference-to-video" ||
			operation === "multimodal-reference-to-video"
				? "image_with_roles"
				: null;
		return slot
			? quotedFormats(
					slot,
					[
						"Image URL (`jpg`/`jpeg`/`png`/`webp`, recommended `300`-`6000 px`, aspect ratio `0.4`-`2.5`, max `30 MB`).",
					],
					"8159090d1eb1c2edf73506cc587f07d01f020eb92e625ab928a6c98d8b916950",
				)
			: [];
	}
	const page = toapisAdmittedPages.find((page) => page.models.includes(model));
	const edit = page?.edit;
	if (operation !== "reference-image-edit" || !page || !edit) return [];
	return quotedFormats(
		"image_urls",
		[edit.fileQuote?.quote, edit.countQuote.quote],
		page.markdownSha256,
	);
}

export function referenceFormats(items: readonly CoverageItem[]) {
	const lines = items.flatMap((item) => {
		if (item.option !== undefined) return [];
		const evidence = item.provider === "poyo" ? poyoQuotes(item) : toapisQuotes(item);
		const queued = item.state === "verified" || item.state === "contract-covered";
		return evidence.flatMap(({ format, slot, quote, digest, unsupported }) => {
			const key = `| ${item.provider} | \`${item.model}\` | \`${item.route}\` | \`${item.operation}\` | \`${slot}\` | ${format}`;
			const link = unsupported
				? "Provider unsupported"
				: queued
					? "Offered unchecked"
					: `Held — ${item.reason}`;
			const file = unsupported
				? "Provider unsupported"
				: item.state === "verified" &&
						format === "WebP" &&
						slot === "image_urls" &&
						(isBriaWebpKey(item) || isQwenWebpKey(item))
					? "Offered for still SDR WebP"
					: item.state === "verified" &&
							format === "GIF" &&
							slot === "image_urls" &&
							offersBriaGif(item)
						? "Offered for single-frame GIF"
						: "Held — local format unqualified for this key";
			const source = `${quote.replaceAll("|", "\\|").replaceAll("\n", " ")} (\`${digest}\`)`;
			return [
				`${key} | Public URL | ${link.replaceAll("|", "\\|")} | ${source} |`,
				`${key} | Local file | ${file} | ${source} |`,
			];
		});
	});
	return [
		"| Provider | ID | Route | Operation | Slot | Format | Transport | Disposition | Pinned input quote and hash |",
		"| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
		...lines,
	].join("\n");
}
