// Authored ToAPIs model guide pages for the collector tests, in the layout the public guides used
// from 2026-12-04: the price table nested inside the model card, Common Cost Examples above it, and
// the page's quote data embedded in its Next.js flight strings. No downloaded page is copied here.

export type GuideTier = {
	/** The first cell, e.g. `1K` or `1K · low`. */
	label: string;
	/** Appended to the first cell in its own span, e.g. `Includes 1 reference image.` */
	note?: string;
	/** A group heading row placed before this row, e.g. `Without video input`. */
	group?: string;
	/** The price shown, e.g. `$0.016`, or `Quoting…`. */
	shown: string;
	credits?: string;
	params: Record<string, string | number | boolean> | null;
	/** The embedded `unit_price`. */
	unitPrice: number;
	/** The embedded `display_price` without the flight escape, by default `unitPrice` to 4 places. */
	display?: string;
	/** Other quote fields, e.g. `input_image_unit_price`. */
	quote?: Record<string, unknown>;
};

export type GuidePage = {
	slug: string;
	model: string;
	title: string;
	unit?: "req" | "1M total tokens";
	/** How a per-request page's quotes bill: by request, or by delivered image from 2026-12-09. */
	charge?: "per_request" | "per_image";
	/** The unit the price table shows, by default the charge's: `req`, `image` or tokens. */
	shownUnit?: string;
	priceColumn?: "ToAPIs Price" | "Total per request";
	/**
	 * Which "Reference images" buttons above the price table are pressed, one state per toggle, or
	 * `false` for no toggle. By default a per-image table shows `{ none: true, with: false }` and
	 * others show none.
	 */
	referenceToggle?: ReferenceToggle | readonly ReferenceToggle[] | false;
	/** Pricing card controls preceding the visible table. */
	controls?: string;
	/** Additional embedded rows for modes hidden by the current selector. */
	hiddenTiers?: GuideTier[];
	tiers: GuideTier[];
	capabilities?: Record<string, unknown>;
	/** Common Cost Examples: the spec line and the cost shown, e.g. `["1K · 1 text-to-image", "$0.0429"]`. */
	costs?: [string, string][];
	/** Other models' quote data on the same page. */
	others?: Record<string, unknown>;
	/** Change the model's quote record before it is embedded. */
	record?: (record: Record<string, unknown>) => unknown;
	/** Split the flight data across this many chunks. */
	chunks?: number;
	/** Replace the whole flight data, e.g. to remove or duplicate it. */
	flight?: string;
	canonical?: string;
	/** The status line under the price table. */
	status?: string;
	/** Extra markup at the end of the page body. */
	tail?: string;
};

export type ReferenceToggle = { none: boolean; with: boolean };

/** A "Reference images" toggle with the buttons `pressed` names pressed. */
export function referenceToggleHtml(pressed: ReferenceToggle): string {
	return `<div><span>Reference images</span><div role="group" aria-label="Reference images"><button type="button" aria-pressed="${pressed.none}">No reference images</button><button type="button" aria-pressed="${pressed.with}">With reference images</button></div></div>`;
}

export const guideUrl = (slug: string) => `https://toapis.com/model-guide/${slug}`;

const tokenSuffix = "/1M total tokens";

function round4(value: number): string {
	return value.toFixed(4);
}

function quoteRecord(page: GuidePage) {
	const tokens = page.unit === "1M total tokens";
	const tiers = [...page.tiers, ...(page.hiddenTiers ?? [])];
	const rows = tiers.map(({ params, unitPrice, display, quote }, index) => ({
		key: params
			? Object.entries(params)
					.map(([key, value]) => `${key}=${value}`)
					.join("|")
			: "default",
		params,
		...(index === 0 && { is_default: true }),
		quote: {
			model: page.model,
			model_name: page.model,
			charge_type: tokens ? "per_token" : (page.charge ?? "per_request"),
			unit_price: unitPrice,
			...(page.charge === "per_image" && {
				result_rates: { default: { conditions: params ?? {}, unit_price: unitPrice } },
				max_results: 1,
			}),
			estimated_price: unitPrice,
			// The flight encoding escapes a leading `$` as `$$`.
			display_price: `$$${display ?? round4(unitPrice)}${tokens ? tokenSuffix : ""}`,
			estimated_price_type: tokens ? "unit_price" : "normal",
			...(tokens && { price_basis: "total_tokens", unit: "1m_tokens" }),
			...(page.charge === "per_image" && { price_basis: "results", unit: "image" }),
			...quote,
		},
	}));
	const record: Record<string, unknown> = {
		model: page.model,
		sales_region: "global",
		currency: "USD",
		dimensions: [],
		capabilities: page.capabilities ?? {},
		default_row_key: rows[0]?.key,
		rows,
	};
	return page.record ? page.record(record) : record;
}

/** The page's flight scripts: a layout row, then the props row that carries the quote data. */
export function flightScripts(payload: string, chunks = 1): string {
	const size = Math.ceil(payload.length / chunks);
	const parts = Array.from({ length: chunks }, (_, index) =>
		payload.slice(index * size, (index + 1) * size),
	);
	return [
		"<script>self.__next_f.push([0])</script>",
		...parts.map((part) => `<script>self.__next_f.push([1,${JSON.stringify(part)}])</script>`),
	].join("");
}

export function quoteFlight(data: Record<string, unknown>): string {
	return `0:["$","div",null,{}]\n1a:${JSON.stringify({ initialPricingRatesByModel: data, initialModel: Object.keys(data)[0] })}\n`;
}

function priceCell(shown: string, unit: string) {
	return `<td><div>${shown}<span>/ <!-- -->${unit}</span></div><div data-pricing-budget="">~100 ${unit} / $10</div></td>`;
}

export function guidePage(page: GuidePage): string {
	const unit = page.shownUnit ?? page.unit ?? (page.charge === "per_image" ? "image" : "req");
	// Per-image guides switch the table between base rates and rates with references.
	const pressed =
		page.referenceToggle ?? (page.charge === "per_image" && { none: true, with: false });
	const referenceToggle = pressed ? [pressed].flat().map(referenceToggleHtml).join("") : "";
	const rows = page.tiers
		.map(
			({ label, note, group, shown, credits = "1" }) =>
				`${group ? `<tr><td colspan="5">${group}</td></tr>` : ""}<tr><td>${label}${note ? `<span>${note}</span>` : ""}</td><td data-label="Credit Price (Est.)">${credits} credits / ${unit}</td>${priceCell(shown, unit)}<td data-label="Official API">—</td><td>—</td></tr>`,
		)
		.join("");
	const costs = page.costs
		? `<section id="module-cost"><div><h2>Common Cost Examples</h2></div><div>${page.costs
				.map(
					([spec, cost]) =>
						`<article><div><h3>Example</h3><p>${spec}</p></div><div><div><div>${cost}</div><div>1 credits</div></div></div></article>`,
				)
				.join("")}</div></section>`
		: "";
	const flight =
		page.flight ??
		flightScripts(quoteFlight({ [page.model]: quoteRecord(page), ...page.others }), page.chunks);
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>${page.title} API</title><link rel="canonical" href="${page.canonical ?? guideUrl(page.slug)}"/></head><body><main><nav><a href="/models">Back to Models</a></nav><h1>${page.title}</h1>${costs}<section id="module-pricing"><div><h2>${page.title} Model Pricing</h2><p>Directly synced with the ToAPIs pricing catalog and live SKU rates.</p></div><div data-single-model-pricing-card=""><table><thead><tr><th scope="col">Model</th><th scope="col">ToAPIs Price</th><th scope="col">Official API</th><th scope="col">Savings</th></tr></thead><tbody><tr><td>${page.title}<span>${page.model}</span></td><td>From${page.tiers[0]?.shown ?? ""}/ ${unit}</td><td>—</td><td>—</td></tr><tr><td colspan="4">${referenceToggle}${page.controls ?? ""}<div><table><thead><tr><th scope="col">Item / Spec</th><th scope="col">Credit Price (Est.)</th><th scope="col">${page.priceColumn ?? "ToAPIs Price"}</th><th scope="col">Official API</th><th scope="col">Savings</th></tr></thead><tbody>${rows}</tbody></table><p role="status">${page.status ?? "Base generation fee only."}</p></div><div><p>Credit values are estimated at 1 credit ≈ $0.005. Final deductions follow your billing ledger.</p></div></td></tr></tbody></table></div></section><section id="module-params"><table><thead><tr><th>Parameter</th><th>Type</th></tr></thead><tbody><tr><td>resolution</td><td>enum</td></tr></tbody></table></section>${page.tail ?? ""}</main>${flight}</body></html>`;
}

/**
 * Seedream 5.5 as its guide showed it on 2026-12-09: four tiers billed per delivered image with
 * at most one result, and the reference rate in data only. Until then the same rates were billed
 * per request.
 */
export const seedream55: GuidePage = {
	slug: "doubao-seedream-5-5",
	model: "doubao-seedream-5-5",
	title: "Seedream 5.5",
	priceColumn: "Total per request",
	charge: "per_image",
	capabilities: {
		reference_image: {
			enabled: true,
			min_count: 0,
			max_count: 10,
			free_count: 0,
			input_image_unit_price: 0.0064,
		},
	},
	tiers: (
		[
			["1K", "$0.016", 0.016],
			["1.5K", "$0.016", 0.016],
			["2K", "$0.028", 0.028],
			["3K", "$0.0632", 0.0632],
		] as const
	).map(([resolution, shown, unitPrice]) => ({
		label: resolution,
		shown,
		params: { resolution },
		unitPrice,
		quote: { input_image_unit_price: 0.0064 },
	})),
};

/** Standard Mini's token grid, observed 2026-12-06. Budget examples are per-second P75 estimates. */
// https://toapis.com/model-guide/seedance-2-mini, HTML SHA-256
// 96164c3ab199496c3a37ddce43c52f328e53d40870b7de2bea17d20b76917b37.
// Each quote names seedance-2-mini; the global sales region is separate from the model ID.
export const seedance2Mini: GuidePage = {
	slug: "seedance-2-mini",
	model: "seedance-2-mini",
	title: "Seedance 2.0 Mini",
	unit: "1M total tokens",
	tiers: (
		[
			[false, "480p", 1.88806],
			[false, "720p", 1.88806],
			[true, "480p", 1.149254],
			[true, "720p", 1.149254],
		] as const
	).map(([video, resolution, unitPrice], index) => ({
		label: resolution,
		...(index % 2 === 0 && { group: video ? "With video input" : "Without video input" }),
		shown: `$${unitPrice.toFixed(4)}`,
		params: { has_video_input: video, resolution },
		unitPrice,
	})),
	costs: [["720p · 5s text-to-video · ~$0.0409/s", "~$0.2045"]],
};

const seedanceRates = [
	[false, "480p", "$10.00", 10],
	[false, "720p", "$10.00", 10],
	[false, "1080p", "$11.00", 11],
	[false, "4k", "$4.70", 4.7],
	[true, "480p", "$6.00", 6],
	[true, "720p", "$6.00", 6],
	[true, "1080p", "$6.5714", 6.571429],
	[true, "4k", "$2.90", 2.9],
] as const;

/** Seedance 2.5 as its guide showed it on 2026-12-04: token rates by video input and resolution. */
export const seedance25: GuidePage = {
	slug: "seedance-2-5",
	model: "seedance-2-5",
	title: "Seedance 2.5",
	unit: "1M total tokens",
	tiers: seedanceRates.map(([video, resolution, shown, unitPrice], index) => ({
		label: resolution === "4k" ? "4K" : resolution,
		...(index % 4 === 0 && { group: video ? "With video input" : "Without video input" }),
		shown,
		params: { duration: "30", has_video_input: video, resolution },
		unitPrice,
	})),
	// The page also carries the extension model's per-request rates.
	others: {
		"seedance-2.5-ext": {
			model: "seedance-2.5-ext",
			sales_region: "global",
			currency: "USD",
			rows: [
				{
					key: "duration=14|spec=4–14s",
					params: { duration: "14", spec: "4–14s" },
					quote: {
						model: "seedance-2.5-ext",
						charge_type: "per_request",
						unit_price: 1.25,
						estimated_price: 1.25,
						display_price: "$$1.2500",
					},
				},
			],
		},
	},
};

export const conversionUrl = "https://toapis.com/pricing";

export const conversionPage = `<!doctype html><html><head><link rel="canonical" href="${conversionUrl}"/></head><body><main><h1>Pricing</h1><a href="/dashboard/billing"><span>1 credit ≈ $0.005</span></a></main></body></html>`;

/** gpt-image-2.5-flare: its guide lives at another slug, under a family title, and each rate includes one reference. */
export const gptImage25Flare: GuidePage = {
	slug: "gpt-image-2-5",
	model: "gpt-image-2.5-flare",
	title: "GPT-Image-2.5",
	tiers: (
		[
			["1K", "$0.0225", 0.0225],
			["2K", "$0.03", 0.03],
			["4K", "$0.0375", 0.0375],
		] as const
	).map(([resolution, shown, unitPrice]) => ({
		label: resolution,
		note: "Includes 1 reference image.",
		shown,
		params: { input_image_count: 1, resolution },
		unitPrice,
	})),
};

/** Doubao Seedream 5.0 Pro: its table shows "Quoting…", and Common Cost Examples carry the rates. */
export const seedream50Pro: GuidePage = {
	slug: "doubao-seedream-5-0-pro",
	model: "doubao-seedream-5-0-pro",
	title: "Doubao Seedream 5.0 Pro",
	priceColumn: "Total per request",
	// This guide states the included reference under the table, not on each row.
	status: "Includes 1 reference image. Quoting…",
	capabilities: { reference_image: { enabled: true, min_count: 1, max_count: 10, free_count: 0 } },
	costs: [
		["1K · 1 text-to-image", "$0.0429"],
		["2K · 1 text-to-image", "$0.0857"],
	],
	tiers: (
		[
			["1k", 0.042857],
			["2k", 0.085714],
		] as const
	).map(([resolution, unitPrice]) => ({
		label: resolution.toUpperCase(),
		shown: "Quoting…",
		params: { input_image_count: 1, resolution },
		unitPrice,
	})),
};

/** Grok Image 2.0: tiers by quality at one resolution, and a stated charge per reference. */
export const grokImage20: GuidePage = {
	slug: "grok-image-2-0",
	model: "grok-image-2.0",
	title: "Grok Image 2.0",
	priceColumn: "Total per request",
	capabilities: {
		reference_image: {
			enabled: true,
			min_count: 0,
			max_count: 5,
			free_count: 0,
			input_image_unit_price: 0.008,
		},
	},
	tiers: (
		[
			["low", "$0.032", 0.032],
			["medium", "$0.048", 0.048],
		] as const
	).map(([quality, shown, unitPrice]) => ({
		label: `1K · ${quality}`,
		shown,
		params: { quality, resolution: "1k" },
		unitPrice,
		quote: { input_image_unit_price: 0.008 },
	})),
};

/** Seedream 4.0: one Default rate and no reference pricing. */
export const seedream40: GuidePage = {
	slug: "doubao-seedream-4-0",
	model: "doubao-seedream-4-0",
	title: "Seedream 4.0",
	tiers: [{ label: "Default", shown: "$0.0285", params: null, unitPrice: 0.0285 }],
};

/** A one-rate guide for any per-request spec, for runs that read every guide. */
export function plainGuide(spec: {
	model: string;
	slug: string;
	title: string;
	tier: readonly string[];
}): GuidePage {
	const params = Object.fromEntries(
		spec.tier.map((key) => [key, key === "quality" ? "low" : "1K"]),
	);
	return {
		slug: spec.slug,
		model: spec.model,
		title: spec.title,
		tiers: [
			{
				label: spec.tier.length ? Object.values(params).reverse().join(" · ") : "Default",
				shown: "$0.02",
				params: spec.tier.length ? params : null,
				unitPrice: 0.02,
			},
		],
	};
}

export function taskModeSelector(active = "Generate / Edit") {
	return `<div role="group" aria-label="Task Mode">${[
		"Generate / Edit",
		"Image Upscale",
		"Layered Images",
	]
		.map((mode) => `<button aria-pressed="${mode === active}">${mode}</button>`)
		.join("")}</div>`;
}

export const bananaRates = [
	["1K", 0.02],
	["2K", 0.025],
	["4K", 0.04],
	["8K", 0.06],
] as const;

const bananaTiers = bananaRates.map(([resolution, unitPrice]) => ({
	label: resolution,
	shown: `$${unitPrice}`,
	params: { resolution },
	unitPrice,
}));

// https://toapis.com/model-guide/gemini-nano-banana-3, 2026-12-15 02:08 UTC
// SHA-256 355fcdc7f6d37e27aa47fda35f6a617c51245c142258cf3f562c16ebdceb2d48.
// Generate / Edit reserves one unit. Upscale quotes one result and layer reserves four.
export const bananaNotice =
	"Billed per actual output image; 1 image pre-authorized on submit, settled by actual output count if multiple images are generated (up to 30 images)";
const reservation = { max_results: 30, estimated_price_type: "maximum_reservation" };
export const bananaGuide = {
	model: "gemini-nano-banana-3",
	slug: "gemini-nano-banana-3",
	title: "Gemini Nano Banana 3",
	charge: "per_image",
	referenceToggle: false,
	controls: taskModeSelector(),
	tiers: bananaTiers.map((tier, index) => ({
		...tier,
		note: bananaNotice,
		credits: ["4", "5", "8", "12"][index],
		quote: reservation,
	})),
	hiddenTiers: [
		...bananaTiers.slice(1).map((tier) => ({
			...tier,
			params: { ...tier.params, task: "upscale" },
		})),
		...bananaTiers.map((tier) => ({
			...tier,
			params: { ...tier.params, task: "layer" },
			quote: { ...reservation, estimated_price: tier.unitPrice * 4 },
			display: (tier.unitPrice * 4).toFixed(4),
		})),
	],
	record: (record) => ({
		...record,
		param_schema: {
			input_image_count: { type: "integer", default: 0, min: 0, max: 14, affects: ["routing"] },
		},
	}),
} satisfies GuidePage;
