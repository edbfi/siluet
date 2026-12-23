import { offersBriaGif } from "../../src/lib/shared/image-studio/bria-gif";
import { isBriaWebpKey, isQwenWebpKey } from "../../src/lib/shared/image-studio/local-webp";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import { toapisAdmittedPages } from "../../src/lib/shared/media-catalog/toapis/descriptors";
import {
	seedream50LitePage,
	seedream50Page,
} from "../../src/lib/shared/media-catalog/toapis/seedream-5.0";
import type { CoverageItem } from "./coverage/items";
import { pinned } from "./derive";
import type { QuotedSection } from "./drift/sources";
import { toapisQuoteLinks } from "./providers/toapis/page-paths";
import pageReviews from "./sources/page-reviews.json";
import catalog from "./sources/poyo-51e1b35.json";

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

// These input formats appear in model guides only. Match the watched section and
// quote for the specific operation and wire, including optional Muse source references.
function poyoGuideFormats({ model, operation }: CoverageItem): InputQuote[] {
	const guide = (slug: string, slot: string, quote: string) => {
		const page = pageReviews.pages.find((page) => page.url === `https://poyo.ai/models/${slug}`);
		const section = page?.sections?.find((section: QuotedSection) =>
			section.quotes?.includes(quote),
		);
		if (!section) throw new Error(`Missing ${model} ${slot} input format evidence.`);
		return quotedFormats(slot, [quote], section.sha256);
	};
	if (model === "muse-image-2" && operation === "reference-image-edit")
		return guide(model, "image_urls", "JPEG, PNG or WebP · up to 20 MB each");
	if (model === "muse-video-2") {
		if (operation === "first-frame-to-video")
			return guide(model, "image_urls", "1 image: JPEG, PNG, or WebP, up to 20 MB");
		if (["reference-to-video", "video-to-video", "video-extension"].includes(operation))
			return guide(
				model,
				"reference_image_urls",
				"Up to 20 reference images (JPEG, PNG, or WebP, up to 20 MB each)",
			);
	}
	if (model === "kling-4.5-preview" && frames.has(operation))
		return guide("kling-4-5-preview", "image_urls", "1 or 2 public image URLs (JPG, PNG or WEBP)");
	return [];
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
	for (const quote of poyoGuideFormats(item)) result.set(`${quote.slot} ${quote.format}`, quote);
	const referenceMode = ["reference-to-video", "image-reference-to-video"].includes(operation);
	const referenceWire = schemas.some(({ schema }) =>
		Object.hasOwn(schema?.properties ?? {}, "reference_image_urls"),
	)
		? "reference_image_urls"
		: "image_urls";
	const slots = [
		...(imageInputOperations.has(operation) ? ["image_urls"] : []),
		...(referenceMode ? [referenceWire] : []),
		...(operation === "mask-image-edit" || operation === "inpaint" ? ["mask_url"] : []),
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

// Input quotes missing from the descriptors. These records grant no admission.
function additionalWebp({ model, operation, route }: CoverageItem): InputQuote[] {
	if (route === "POST /v1/images/generations") {
		const edit = operation === "reference-image-edit";
		if (
			(seedream50Page.models.includes(model) || seedream50LitePage.models.includes(model)) &&
			(edit || operation === "sequential-image-set")
		)
			// Seedream 5.0, lines 99–110 and 189.
			return quotedFormats(
				"image_urls",
				["- Image formats: jpeg, png, webp"],
				seedream50Page.models.includes(model)
					? "b723fa0966ed71bb14cab5be0646083c3892bd40a6a80ff18f15d07d9cbf60e5"
					: "d18e46bb8782f56e10e99a7bcff4c22a4b8c0d4213e20c3d606b64a8ebb99b07",
			);
		if (
			model === "doubao-seedream-5-0-pro-global" &&
			(edit || operation === "image-layer-decomposition")
		)
			// Seedream 5.0 Pro, lines 103–116. The same field excludes WebP in layer mode.
			return [
				{
					slot: "image_urls",
					format: "WebP",
					quote:
						"- Image formats: jpeg, png, webp for ordinary generation/editing; jpeg, png only for layer decomposition",
					digest: "23663c392970a3a054edd9d98577769d44241fd1dc13aee142955956bf53fb0b",
					...(!edit && { unsupported: true as const }),
				},
			];
	}
	if (route === "POST /v1/videos/generations") {
		if (
			(model === "seedance-2-6" || model === "seedance-2-6-flash") &&
			(frames.has(operation) ||
				operation === "multimodal-reference-to-video" ||
				operation === "video-edit")
		)
			// Seedance 2.6 and Flash, lines 76–85 and 228–238. Only the explicit role array states the image formats.
			return quotedFormats(
				"image_with_roles",
				[
					"`jpg`/`jpeg`/`png`/`webp`, recommended `300`-`6000 px`, aspect ratio `0.4`-`2.5`, max `30 MB`",
				],
				model === "seedance-2-6"
					? "a7dcf70580096a4a70dbeb02381208d7514061a498a98a03e375c9992ecbdfa8"
					: "619bde75ef0404012e84e194c2f819573a65bc2f6db4a6d6286e186e84762430",
			);
		if (model === "muse-video-2") {
			const digest = "bd8b8d3e3e7bea42a7a61d5035ceac886ba570a6c609eaf3666a4326d9189c4a";
			if (operation === "multimodal-reference-to-video")
				return quotedFormats(
					"image_urls",
					[
						"Public HTTP(S) reference image URLs (JPG, PNG, or WEBP), up to `20` images (capped at `10` total attachments across all media when combined with frames or PDF documents). Upload local images first via the [Upload Image API](/docs/en/api-reference/uploads/images).",
					],
					digest,
				);
			if (operation === "first-frame-to-video" || operation === "first-and-last-frame-to-video") {
				const slots = quotedFormats(
					"first_frame_image",
					[
						"Public HTTP(S) URL of the starting frame image (JPG, PNG, or WEBP). Upload local images first via the [Upload Image API](/docs/en/api-reference/uploads/images).",
					],
					digest,
				);
				if (operation === "first-and-last-frame-to-video")
					slots.push(
						...quotedFormats(
							"last_frame_image",
							[
								"Public HTTP(S) URL of the ending frame image (JPG, PNG, or WEBP) for first-to-last frame transitions.",
							],
							digest,
						),
					);
				return slots;
			}
		}
		if (
			model === "pixverse-v7" &&
			(operation === "first-frame-to-video" || operation === "multimodal-reference-to-video")
		)
			return quotedFormats(
				operation === "first-frame-to-video" ? "image_urls" : "image_references",
				[
					"| Image | JPG, JPEG, PNG, WebP | Up to 10 MB per image; width and height each up to 4096 px; GIF is not supported |",
				],
				"13b58e50b5172633995725ac41512c5fa018b03059d017c150a3ff5fcab418d0",
			);
	}
	if (
		model !== "magi-2" ||
		route !== "POST /v1/videos/generations" ||
		![
			"first-frame-to-video",
			"first-and-last-frame-to-video",
			"multimodal-reference-to-video",
		].includes(operation)
	)
		return [];
	// MAGI-2, lines 100–114. Only an ending frame takes last_frame_url.
	const digest = "28e6d67afe16661511ff714f1ef85beb2a4c4a84513d94a248c05cbd1612c8a3";
	const slots = quotedFormats(
		"image_urls",
		[
			"Public HTTP(S) image URLs (JPG / PNG / WEBP). Upload local images first via [Upload Images](/docs/en/api-reference/uploads/images).",
		],
		digest,
	);
	if (operation === "first-and-last-frame-to-video")
		slots.push(
			...quotedFormats(
				"last_frame_url",
				[
					"Optional single public HTTP(S) image URL (JPG / PNG / WEBP) specifying the ending frame.",
				],
				digest,
			),
		);
	return slots;
}

function toapisQuotes(item: CoverageItem) {
	const additional = additionalWebp(item);
	if (additional.length) return additional;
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
			const display = item.provider === "toapis" ? toapisQuoteLinks(quote) : quote;
			const source = `${display.replaceAll("|", "\\|").replaceAll("\n", " ")} (\`${digest}\`)`;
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
