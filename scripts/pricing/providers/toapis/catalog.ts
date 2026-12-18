// The public ToAPIs pages the collector reads: the credit conversion and one model guide per
// priced model, named by its guide slug where it differs from the model ID.

import { geminiNanoBanana3Page } from "../../../../src/lib/shared/media-catalog/toapis/gemini-nano-banana-3.ts";

export const conversionSourceUrl = "https://toapis.com/pricing";
export const creditsPerUsd = "200";

export type PricingPage = { html: string; cacheAgeSeconds: number | null };

/** How a model guide prices its model. */
export type GuideSpec = Readonly<{
	model: string;
	/** The guide's URL slug, `https://toapis.com/model-guide/<slug>`. */
	slug: string;
	/** The guide's heading. */
	title: string;
	unit: "request" | "million-total-tokens";
	/** The parameters that select a rate, as the guide's quote rows name them. */
	tier: readonly string[];
	/** Parameters every quote row carries with this one value. */
	fixed?: Readonly<Record<string, string>>;
	/** A required quote duration omitted from the visible labels but retained in the feed. */
	durationTier?: "5s";
	/** The reviewed API terms for the mixed-mode Nano Banana 3 Standard guide. */
	ordinaryTask?: Readonly<{
		markdownUrl: string;
		markdownSha256: string | null;
		includedReferences: number;
		resolutions: readonly string[];
	}>;
}>;

const standardBillingSha256 = "0b6c3deb2a9a181877f560635fd75ee5f9592a3bad9c0158a1051ebbd5dbbec4";
// Generation Markdown lines 61, 90, 121, 221, 787 and 791–797 distinguish requested n from billed
// deliveries. The ordinary rate includes up to fourteen references. Recheck on every re-pin.
const nanoBanana3Guide: GuideSpec = {
	...guide("gemini-nano-banana-3", "gemini-nano-banana-3", "Gemini Nano Banana 3"),
	ordinaryTask: {
		markdownUrl: `${geminiNanoBanana3Page.url}.md`,
		markdownSha256:
			geminiNanoBanana3Page.markdownSha256 === standardBillingSha256 &&
			geminiNanoBanana3Page.count === 1 &&
			geminiNanoBanana3Page.edit?.max === 14
				? standardBillingSha256
				: null,
		includedReferences: 14,
		resolutions: ["1K", "2K", "4K", "8K"],
	},
};

/** The guides of the shipped models. A run fails when either is unreadable. */
export const requiredGuides = [
	{
		model: "doubao-seedream-5-5",
		slug: "doubao-seedream-5-5",
		title: "Seedream 5.5",
		unit: "request",
		tier: ["resolution"],
	},
	{
		model: "seedance-2-5",
		slug: "seedance-2-5",
		title: "Seedance 2.5",
		unit: "million-total-tokens",
		tier: ["has_video_input", "resolution"],
		// Every row is quoted at the 30-second duration; the token rate is the same at any length.
		fixed: { duration: "30" },
	},
] as const satisfies readonly GuideSpec[];

/**
 * Additional models' guides. A guide that fails is left out of that run as a gap, so its model
 * asks for unknown-price consent. This includes the standard Mini's token rates, which do not
 * determine the request total.
 */
export const bestEffortGuides = [
	guide("doubao-seedream-4-0", "doubao-seedream-4-0", "Seedream 4.0", []),
	guide("doubao-seedream-4-5", "doubao-seedream-4-5", "Seedream 4.5", []),
	guide("doubao-seedream-5-0", "doubao-seedream-5-0", "Seedream 5.0", []),
	guide("doubao-seedream-5-0-pro", "doubao-seedream-5-0-pro", "Doubao Seedream 5.0 Pro"),
	guide("flux-2-flex", "flux-2-flex", "FLUX 2 Flex"),
	guide("flux-2-pro", "flux-2-pro", "FLUX 2 Pro"),
	guide(
		"gemini-2.5-flash-image-official",
		"gemini-2-5-flash-image-official",
		"Gemini 2.5 Flash Image Official",
		[],
	),
	guide("gemini-2.5-flash-image-preview", "gemini-2-5-flash-image-preview", "Nano Banana", []),
	guide("gemini-3-pro-image-preview", "gemini-3-pro-image-preview", "Gemini 3 Pro Image Preview"),
	guide(
		"gemini-3.1-flash-image-preview",
		"gemini-3-1-flash-image-preview",
		"Gemini 3.1 Flash Image Preview (Nano Banana 2)",
	),
	guide("gemini-nano-banana-2.1", "gemini-nano-banana-2-1", "Gemini Nano Banana 2.1"),
	nanoBanana3Guide,
	guide("gpt-image-2.5-flare", "gpt-image-2-5", "GPT-Image-2.5"),
	guide("gpt-image-2.5-sunburst", "gpt-image-2-5-sunburst", "GPT Image 2.5 Sunburst"),
	guide("gpt-image-2.6-flare", "gpt-image-2-6", "GPT-Image-2.6"),
	guide("gpt-image-2.6-sunburst", "gpt-image-2-6-sunburst", "GPT Image 2.6 Sunburst"),
	guide("grok-image", "grok-image", "Grok Image"),
	guide("grok-image-2.0", "grok-image-2-0", "Grok Image 2.0", ["quality", "resolution"]),
	guide("kling-image-4.0", "kling-image-4-0", "Kling Image 4.0"),
	guide("qwen-image-3.0", "qwen-image-3-0", "Qwen Image 3.0"),
	guide("qwen-image-3.0-pro", "qwen-image-3-0-pro", "Qwen Image 3.0 Pro"),
	guide("vidu-image", "vidu-image", "Vidu Image"),
	guide("viduq2-fast", "viduq2-fast", "Viduq2 Fast"),
	guide("viduq2-pro", "viduq2-pro", "Viduq2 Pro"),
	{
		model: "seedance-2-mini",
		slug: "seedance-2-mini",
		title: "Seedance 2.0 Mini",
		unit: "million-total-tokens",
		tier: ["has_video_input", "resolution"],
	},
	guide("viduq3-fast", "viduq3-fast", "Viduq3 Fast"),
	// A rate limit stops collection, so keep existing guides ahead of these additions.
	seedanceGuide("seedance-2", "Seedance 2.0"),
	seedanceGuide("seedance-2-fast", "Seedance 2 Fast"),
] as const satisfies readonly GuideSpec[];

function seedanceGuide(model: string, title: string): GuideSpec {
	return {
		model,
		slug: model,
		title,
		unit: "million-total-tokens",
		tier: ["has_video_input", "resolution"],
		durationTier: "5s",
	};
}

/** A per-request image guide, priced by resolution unless `tier` says otherwise. */
function guide(
	model: string,
	slug: string,
	title: string,
	tier: readonly string[] = ["resolution"],
): GuideSpec {
	return { model, slug, title, unit: "request", tier };
}

export function readCreditConversion({ html }: PricingPage): typeof creditsPerUsd {
	let display = "";
	const canonical: (string | null)[] = [];
	new HTMLRewriter()
		.on('head link[rel="canonical"]', {
			element(element) {
				canonical.push(element.getAttribute("href"));
			},
		})
		.on('main a[href="/dashboard/billing"]', {
			text(chunk) {
				display += chunk.text;
			},
		})
		.transform(html);
	if (canonical.length !== 1 || canonical[0] !== conversionSourceUrl) {
		throw new Error("Unexpected ToAPIs canonical URL for credit conversion.");
	}
	// The page advertises one credit ≈ $0.005. Review the conversion if this changes.
	if (!/^1 credit\s*≈\s*\$0\.005$/.test(display.trim())) {
		throw new Error("The ToAPIs public credit conversion has changed or is missing.");
	}
	return creditsPerUsd;
}
