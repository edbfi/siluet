import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import bundledFeed from "../../../../pricing/v1/poyo.json";
import bundledBasis from "../../../../pricing/v1/poyo-basis.json";
import { retiredPoyoVideoPages } from "../../../../src/lib/server/providers/poyo/retired-video.ts";
import { videoQueueRows } from "../../../../src/lib/server/providers/poyo/video-queue.ts";
import { canonicalJson as catalogJson } from "../../../../src/lib/shared/media-catalog/canonical.ts";
import { poyoQueueRows as queueRows } from "../../../../src/lib/shared/media-catalog/image-queue.ts";
import { poyoLayerRow } from "../../../../src/lib/shared/media-catalog/poyo-layer.ts";
import { estimateDerivedPrice } from "../../../../src/lib/shared/pricing/derived-estimate.ts";
import { estimatePrice } from "../../../../src/lib/shared/pricing/estimate.ts";
import {
	decodePoyoPricingFeed,
	decodeUnfamiliarRate,
} from "../../../../src/lib/shared/pricing/poyo-feed.ts";
import derivedRatesFixture from "../../../../tests/fixtures/poyo-derived-rates.json";
import g7cFixture from "../../../../tests/fixtures/poyo-g7c.json";
import { g7cRateKeys } from "../../../../tests/fixtures/poyo-g7c-keys.ts";
import pageReviews from "../../../media-catalog/sources/page-reviews.json";
import pinned from "../../../media-catalog/sources/poyo-51e1b35.json";
import { canonicalJson } from "../../local-feed.ts";
import { catalogRows, type DerivedOperation, derivedOperations, formRate } from "./catalog.ts";
import { type PriceForm, priceFormFor, priceForms, rateKeyFor } from "./forms.ts";
import h3Contract from "./h3-max-contract.json";
import { collectPoyoPricing } from "./source.ts";
import { unpricedFor } from "./unpriced.ts";

const secondRates: Readonly<Record<string, unknown>> = {
	"magi-2": { kind: "per-second", credits: "14" },
	"kling-3.0-turbo/standard": { kind: "per-second", credits: "17" },
	"kling-3.0-turbo/standard:first-frame-to-video": { kind: "per-second", credits: "17" },
	"kling-3.0-turbo/pro": { kind: "per-second", credits: "22" },
};
const kling45Rate = { kind: "per-second-table", table: { "480p": "8.8", "1080p": "35.4" } };
const kling45Rates = {
	"kling-4.5-preview": kling45Rate,
	"kling-4.5-preview:first-frame-to-video": kling45Rate,
	"kling-4.5-preview:first-and-last-frame-to-video": kling45Rate,
};
const pixverseRate = {
	kind: "per-second-table",
	table: { "480p": "5.76", "720p": "11.36", "1080p": "22.72", "2k": "42.72" },
};
const pixverseRates = {
	"pixverse-v7": pixverseRate,
	"pixverse-v7:first-frame-to-video": pixverseRate,
	"pixverse-v7:reference-to-video": pixverseRate,
};
const seedance26Rate = {
	kind: "per-second-table",
	table: { "720p": "50.6", "1080p": "124.5", "4k": "202.2" },
};
const museVideoRate = { kind: "per-second-table", table: { "720p": "14.4" } };
const museVideoRates = {
	"muse-video-2": museVideoRate,
	"muse-video-2:first-frame-to-video": museVideoRate,
	"muse-video-2:reference-to-video": museVideoRate,
};
const layerRate = {
	"seedream-5.5-layerize:image-layer-decomposition": {
		kind: "per-request-reference-table",
		table: { "1K": "4", "1.5K": "4", "2K": "7", auto: "7" },
		perReference: "1.6",
	},
};

const flux31TextRates = {
	"flux-3.1/text-to-video": { kind: "per-second-table", table: { "720p": "24", "1080p": "44" } },
	"flux-3.1-fast/text-to-video": {
		kind: "per-second-table",
		table: { "720p": "20", "1080p": "40" },
	},
};

const singleImageRates = {
	"flux-3.1-image": {
		kind: "per-image-by-resolution",
		resolutions: { "1K": "4.8", "2K": "9.6", "4K": "44.8" },
	},
	"flux-3.1-image-fast": {
		kind: "per-image-by-resolution",
		resolutions: { "1K": "2.4", "2K": "6.4", "4K": "17.6" },
	},
	"muse-image-2": { kind: "per-request", credits: "1.8" },
};
const singleImageEditRates = Object.fromEntries(
	Object.entries(singleImageRates).map(([model, rate]) => [`${model}:reference-image-edit`, rate]),
);

// Kling's pricing page lists 13 credits per 2K panel, including sequential delivery.
// https://poyo.ai/hub/kling-4-0-image-api-pricing
const klingSetRate = {
	"kling-4.0-image:sequential-image-set": {
		kind: "per-image-by-resolution",
		resolutions: { "2K": "13" },
	},
};
// The four SDR operations share the table without video input. Only the two lower tiers queue.
const kling4Rates = Object.fromEntries(
	[
		"kling-4.0",
		"kling-4.0:first-frame-to-video",
		"kling-4.0:first-and-last-frame-to-video",
		"kling-4.0:reference-to-video",
	].map((key) => [
		key,
		{ kind: "per-second-table", table: { "720p": "28.5", "1080p": "42.5", "4k": "99" } },
	]),
);
const klingO3StandardRate = { kind: "per-second-table", table: { false: "10", true: "13" } };
const hailuo23Rate = {
	kind: "per-request-table",
	table: { "768p": { "6": "35", "10": "70" }, "1080p": { "6": "60" } },
};
// Kling 2.1 Standard prices a start by duration. Kling 2.5 Turbo Pro prices text by
// duration and 2.6 prices text by seconds and sound.
const klingAndHailuoRates = {
	"kling-2.1/standard:first-frame-to-video": {
		kind: "per-request-table",
		table: { "5": "30", "10": "60" },
	},
	"kling-2.5-turbo-pro": { kind: "per-request-table", table: { "5": "42", "10": "84" } },
	"kling-2.6": { kind: "per-second-table", table: { false: "13", true: "24" } },
	// Kling 3.0 Standard and Pro bill as 2.6 does (2026-12-10): {"false": 27, "true": 39} and
	// {"false": 39, "true": 49}.
	"kling-3.0/standard": { kind: "per-second-table", table: { false: "27", true: "39" } },
	"kling-3.0/standard:first-and-last-frame-to-video": {
		kind: "per-second-table",
		table: { false: "27", true: "39" },
	},
	"kling-3.0/pro": { kind: "per-second-table", table: { false: "39", true: "49" } },
	// Kling O3 Standard and Pro bill the same way, and Hailuo 02's text bills 768P by duration; all
	// three queue on host documentation's frame sizes (2026-12-10).
	"kling-o3/standard": klingO3StandardRate,
	"kling-o3/standard:first-frame-to-video": klingO3StandardRate,
	"kling-o3/standard:first-and-last-frame-to-video": klingO3StandardRate,
	"kling-o3/pro": { kind: "per-second-table", table: { false: "13", true: "16" } },
	"hailuo-2.3": hailuo23Rate,
	"hailuo-2.3:first-frame-to-video": hailuo23Rate,
	"hailuo-02": { kind: "per-request-table", table: { "6": "42", "10": "70" } },
};
const revision = "1234567890abcdef1234567890abcdef12345678";
const sourceDate = "2026-11-18T14:43:22Z";
// One pinned clock dates the history check, floored to the second.
const clock = () => Date.parse("2026-11-22T13:30:00.750Z");
const confirmedAt = "2026-11-22T13:30:00Z";
const license = "\uFEFFSynthetic license for offline tests\n";
const commitsUrl =
	"https://api.github.com/repos/PoyoAPI/poyo-devtools/commits?path=artifacts%2Fcapability-catalog.json&per_page=1";
const rawBase = `https://raw.githubusercontent.com/PoyoAPI/poyo-devtools/${revision}/`;

function fixture() {
	const zImage = {
		model_id: "z-image",
		category: "text2img",
		service_type: "generate",
		execution_mode: "async",
		status: "stable",
		output_schema: { type: "object" },
		input_schema: {
			type: "object",
			description:
				"Input parameters for generation. `size` is required for text-to-image. When `image_urls` is present, the request is routed to image editing automatically and `size` becomes optional.",
			required: ["prompt"],
			properties: {
				prompt: { type: "string", maxLength: 1000 },
				size: { type: "string", enum: ["1:1", "4:3", "3:4", "16:9", "9:16"] },
				image_urls: { type: "array", items: { type: "string", format: "uri" }, maxItems: 1 },
				enable_safety_checker: { type: "boolean", default: true },
			},
		},
		billing: {
			type: "fixed",
			unit: "request",
			credits: 3.25,
			input_credits: null,
			output_credits: null,
		},
	};
	const seedream = {
		model_id: "seedream-5.5",
		category: "image",
		service_type: "generate",
		execution_mode: "async",
		status: "stable",
		output_schema: { type: "object" },
		input_schema: {
			type: "object",
			required: ["prompt"],
			additionalProperties: false,
			description: "Generate one image. With image_urls, edit or combine the reference images.",
			properties: {
				prompt: { type: "string", minLength: 5, maxLength: 5000 },
				size: {
					type: "string",
					enum: ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9", "auto"],
				},
				image_urls: {
					type: "array",
					items: { type: "string", format: "uri" },
					minItems: 1,
					maxItems: 10,
				},
				enable_safety_checker: { type: "boolean", default: true },
				resolution: { type: "string", enum: ["1K", "1.5K", "2K"], default: "2K" },
				background: { type: "string", enum: ["auto", "transparent", "opaque"], default: "auto" },
				output_format: { type: "string", enum: ["png", "jpeg"], default: "png" },
			},
		},
		billing: {
			type: "parameterized",
			unit: "image",
			credits: null,
			formula: "resolution_credits[resolution] + reference_image_count * input_image_credits",
			parameters: {
				resolution: "1K, 1.5K or 2K (defaults to 2K)",
				reference_image_count: "number of image_urls (0 for text-to-image)",
			},
			input_credits: null,
			output_credits: null,
			resolution_credits: { "1K": 4.75, "2K": 8, "1.5K": 5 },
			input_image_credits: 1.125,
		},
	};
	const video = {
		model_id: "h3-max",
		category: "video",
		service_type: "generate",
		execution_mode: "async",
		status: "stable",
		output_schema: { type: "object" },
		input_schema: structuredClone(h3Contract.input_schema),
		billing: {
			...structuredClone(h3Contract.billingRule),
			resolution_credits_per_second: { "480p": 10, "768p": 16, "1080p": 32 },
		},
	};
	const catalog: {
		schema_version: string;
		has_more: boolean;
		next_cursor: null;
		items: { model_id: string }[];
	} = {
		schema_version: "v1-012345abcdef",
		has_more: false,
		next_cursor: null,
		items: [
			...Array.from({ length: 250 }, (_, index) => ({
				model_id: `unrelated-model-${index}`,
				input_schema: { type: "object" },
				output_schema: { type: "object" },
				billing: { type: "unsupported" },
			})),
			video,
			seedream,
			zImage,
		],
	};
	return { catalog, seedream, zImage, video };
}

function source(
	catalog: string = JSON.stringify(fixture().catalog),
	overrides: Record<string, () => Response> = {},
	githubToken?: string,
) {
	const seen: string[] = [];
	return {
		seen,
		async fetch(url: string, init: RequestInit) {
			expect(init.redirect).toBe("error");
			expect(init.signal).toBeDefined();
			const authorization = new Headers(init.headers).get("Authorization");
			expect(authorization).toBe(
				url === commitsUrl && githubToken ? `Bearer ${githubToken}` : null,
			);
			seen.push(url);
			if (overrides[url]) return overrides[url]();
			if (url === commitsUrl) {
				expect(new Headers(init.headers).get("X-GitHub-Api-Version")).toBe("2022-11-28");
				return Response.json([{ sha: revision, commit: { committer: { date: sourceDate } } }]);
			}
			if (url === `${rawBase}artifacts/capability-catalog.json`) return new Response(catalog);
			if (url === `${rawBase}LICENSE`) return new Response(license);
			throw new Error("Unexpected source request");
		},
	};
}

type Gap = NonNullable<Parameters<typeof collectPoyoPricing>[2]>;

/** The feed alone, collected without derived rate keys. */
function collectFeed(
	fetchSource: Parameters<typeof collectPoyoPricing>[0],
	reportGap?: Gap,
	now?: () => number,
	githubToken?: string,
) {
	return collectPoyoPricing(fetchSource, license, reportGap, now, githubToken, []).then(
		({ feed }) => feed,
	);
}

test("collects the whole supported set with exact decimals and the path commit date", async () => {
	const upstream = source();
	const feed = await collectFeed(upstream.fetch, undefined, clock);

	expect(feed).toEqual({
		provider: "poyo",
		revision,
		sourceDate,
		confirmedAt,
		rates: {
			"z-image": { kind: "per-request", credits: "3.25" },
			"seedream-5.5": {
				kind: "per-image-with-references",
				resolutions: { "1K": "4.75", "1.5K": "5", "2K": "8" },
				perReference: "1.125",
			},
			"h3-max": {
				kind: "per-second-by-resolution",
				resolutions: { "480p": "10", "768p": "16", "1080p": "32" },
			},
		},
	});
	expect(upstream.seen).toEqual([
		commitsUrl,
		`${rawBase}artifacts/capability-catalog.json`,
		`${rawBase}LICENSE`,
	]);
	expect(await collectFeed(source().fetch, undefined, clock)).toEqual(feed);
});

test("authenticates only the history request when a GitHub token is set", async () => {
	const token = "fixture-github-token";
	const upstream = source(undefined, {}, token);
	await collectFeed(upstream.fetch, undefined, clock, token);
	expect(upstream.seen).toHaveLength(3);
	const anonymous = source();
	await collectFeed(anonymous.fetch, undefined, clock, "");
	expect(anonymous.seen).toHaveLength(3);
});

test("rejects a catalog commit dated after the confirmation clock", async () => {
	const upstream = source(undefined, {
		[commitsUrl]: () =>
			Response.json([{ sha: revision, commit: { committer: { date: "2026-11-22T13:30:01Z" } } }]),
	});
	await expect(collectFeed(upstream.fetch, undefined, clock)).rejects.toThrow("future");
	expect(upstream.seen).toEqual([commitsUrl]);
	const atClock = source(undefined, {
		[commitsUrl]: () =>
			Response.json([{ sha: revision, commit: { committer: { date: confirmedAt } } }]),
	});
	expect(await collectFeed(atClock.fetch, undefined, clock)).toMatchObject({
		sourceDate: confirmedAt,
		confirmedAt,
	});
});

test("allows reviewed rate fields to change without changing the rules", async () => {
	const { catalog, zImage, seedream } = fixture();
	zImage.billing.credits = 12;
	seedream.billing.resolution_credits["1.5K"] = 6.5;
	const feed = await collectFeed(source(JSON.stringify(catalog)).fetch);

	expect(feed.rates["z-image"]).toEqual({ kind: "per-request", credits: "12" });
	expect(feed.rates["seedream-5.5"]).toMatchObject({ resolutions: { "1.5K": "6.5" } });
});

test.each([
	[
		"catalog version",
		({ catalog }) => {
			catalog.schema_version = "v2-012345abcdef";
		},
	],
	[
		"partial catalog",
		({ catalog }) => {
			catalog.has_more = true;
		},
	],
	[
		"truncated catalog",
		({ catalog }) => {
			catalog.items = catalog.items.slice(-2);
		},
	],
	[
		"a full count of identity-only rows",
		({ catalog }) => {
			catalog.items = catalog.items.map(({ model_id }) => ({ model_id }));
		},
	],
	[
		"an incomplete row in an otherwise valid catalog",
		({ catalog }) => {
			catalog.items[0] = { model_id: "incomplete-model" };
		},
	],
	[
		"duplicate model",
		({ catalog, zImage }) => {
			catalog.items.push(zImage);
		},
	],
] satisfies [string, (input: ReturnType<typeof fixture>) => void][])(
	"fails collection on %s",
	async (_case, change) => {
		const input = fixture();
		change(input);
		await expect(collectFeed(source(JSON.stringify(input.catalog)).fetch)).rejects.toThrow(
			"catalog",
		);
	},
);

test.each([
	[
		"missing Z-Image",
		"z-image",
		({ catalog }) => {
			catalog.items.pop();
		},
	],
	[
		"request billing basis",
		"z-image",
		({ zImage }) => {
			zImage.billing.unit = "image";
		},
	],
	[
		"missing billing parameters",
		"seedream-5.5",
		({ seedream }) => {
			Reflect.deleteProperty(seedream.billing, "parameters");
		},
	],
	[
		"different formula",
		"seedream-5.5",
		({ seedream }) => {
			seedream.billing.formula += " + 1";
		},
	],
	[
		"changed reference units",
		"seedream-5.5",
		({ seedream }) => {
			seedream.billing.parameters.reference_image_count = "number of successful uploads";
		},
	],
	[
		"additional billing rules",
		"seedream-5.5",
		({ seedream }) => {
			Object.assign(seedream.billing, { minimum_credits: 10 });
		},
	],
	[
		"unreviewed model metadata",
		"seedream-5.5",
		({ seedream }) => {
			Object.assign(seedream, { promotion_expiry: "2026-12-10T00:00:00Z" });
		},
	],
	[
		"more images per submission",
		"seedream-5.5",
		({ seedream }) => {
			seedream.input_schema.description = "Generate multiple images per request.";
		},
	],
	[
		"unexpected resolution rate",
		"seedream-5.5",
		({ seedream }) => {
			Object.assign(seedream.billing.resolution_credits, { "4K": 20 });
		},
	],
	[
		"new output-count option",
		"seedream-5.5",
		({ seedream }) => {
			Object.assign(seedream.input_schema.properties, { output_count: { type: "integer" } });
		},
	],
	[
		"a new input named like a schema annotation",
		"seedream-5.5",
		({ seedream }) => {
			Object.assign(seedream.input_schema.properties, { description: { type: "string" } });
		},
	],
	[
		"nested resolution const",
		"seedream-5.5",
		({ seedream }) => {
			Object.assign(seedream.input_schema.properties.resolution, { const: "2K" });
		},
	],
	[
		"unreviewed array item constraint",
		"z-image",
		({ zImage }) => {
			Object.assign(zImage.input_schema.properties.image_urls.items, { pattern: "^https:" });
		},
	],
	[
		"different resolution default",
		"seedream-5.5",
		({ seedream }) => {
			seedream.input_schema.properties.resolution.default = "1K";
		},
	],
	[
		"reference limit drift",
		"seedream-5.5",
		({ seedream }) => {
			seedream.input_schema.properties.image_urls.maxItems = 11;
		},
	],
	[
		"different route",
		"z-image",
		({ zImage }) => {
			zImage.service_type = "edit";
		},
	],
	[
		"negative rate",
		"z-image",
		({ zImage }) => {
			zImage.billing.credits = -1;
		},
	],
	[
		"zero rate",
		"z-image",
		({ zImage }) => {
			zImage.billing.credits = 0;
		},
	],
] satisfies [string, "z-image" | "seedream-5.5", (input: ReturnType<typeof fixture>) => void][])(
	"reports a gap for %s and preserves the other rate",
	async (_case, model, change) => {
		const input = fixture();
		change(input);
		const gaps: string[] = [];
		const feed = await collectFeed(source(JSON.stringify(input.catalog)).fetch, (model) =>
			gaps.push(model),
		);
		const otherModel = model === "z-image" ? "seedream-5.5" : "z-image";

		expect(feed.rates[model]).toEqual({ kind: "unavailable" });
		expect(feed.rates[otherModel].kind).not.toBe("unavailable");
		expect(gaps).toEqual([model]);
		expect(feed.sourceDate).toBe(sourceDate);
	},
);

test("rejects rate syntax or precision outside the feed contract", async () => {
	const catalog = JSON.stringify(fixture().catalog);
	for (const invalid of ['"3.25"', "3.2500000000000000000001", "3.25e0", "-0"]) {
		const upstream = source(catalog.replace("3.25", invalid));
		const feed = await collectFeed(upstream.fetch);
		expect(feed.rates["z-image"]).toEqual({ kind: "unavailable" });
	}
});

test("rejects invalid commit provenance before fetching the raw URL", async () => {
	for (const sha of ["main", revision]) {
		const upstream = source(undefined, {
			[commitsUrl]: () =>
				Response.json([{ sha, commit: { committer: { date: "2026-02-30T00:00:00Z" } } }]),
		});
		await expect(collectFeed(upstream.fetch)).rejects.toThrow("commit provenance");
		expect(upstream.seen).toEqual([commitsUrl]);
	}
});

test("rejects a future path commit date before requesting the raw artifact", async () => {
	const future = new Date(Date.now() + 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
	const upstream = source(undefined, {
		[commitsUrl]: () => Response.json([{ sha: revision, commit: { committer: { date: future } } }]),
	});
	await expect(collectFeed(upstream.fetch)).rejects.toThrow("future");
	expect(upstream.seen).toEqual([commitsUrl]);
});

test("rejects failed downloads, oversized bodies, malformed JSON, and changes to the upstream license", async () => {
	const artifactUrl = `${rawBase}artifacts/capability-catalog.json`;
	for (const [override, message] of [
		[{ [artifactUrl]: () => new Response(null, { status: 429 }) }, "429"],
		[{ [artifactUrl]: () => new Response("x".repeat(2 ** 22 + 1)) }, "size limit"],
		[{ [artifactUrl]: () => new Response("{") }, "invalid JSON"],
		[{ [`${rawBase}LICENSE`]: () => new Response("License changed") }, "license"],
	] as const) {
		await expect(collectFeed(source(undefined, override).fetch)).rejects.toThrow(message);
	}
});

test.each([
	[
		"a reference-mode formula change",
		(video: H3Row) => {
			video.billing.parameters.reference_tokens = "computed for all requests";
		},
	],
	[
		"a missing resolution",
		(video: H3Row) => {
			delete (video.billing.resolution_credits_per_second as Record<string, number>)["768p"];
		},
	],
	[
		"a widened duration",
		(video: H3Row) => {
			video.input_schema.properties.duration.maximum = 20;
		},
	],
	[
		"a new input",
		(video: H3Row) => {
			(video.input_schema.properties as Record<string, unknown>).seed = { type: "integer" };
		},
	],
	[
		"a fractional rate",
		(video: H3Row) => {
			video.billing.resolution_credits_per_second["480p"] = 10.0000001;
		},
	],
] as const)("%s withholds only the H3 rate", async (_name, change) => {
	const { catalog, video } = fixture();
	change(video);
	const gaps: string[] = [];
	const feed = await collectFeed(
		source(JSON.stringify(catalog)).fetch,
		(model) => gaps.push(model),
		clock,
	);
	expect(feed.rates["h3-max"]).toEqual({ kind: "unavailable" });
	expect(feed.rates["z-image"]).toEqual({ kind: "per-request", credits: "3.25" });
	expect(gaps).toEqual(["h3-max"]);
});

type H3Row = ReturnType<typeof fixture>["video"];

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const shipped = ["z-image", "seedream-5.5", "h3-max"];

/** The fixture catalog with more rows, each given the output schema every catalog row has. */
function withEntries(entries: readonly object[]) {
	const { catalog } = fixture();
	// A pinned entry replaces the fixture's own (G8: h3-max's frames read its pinned billing).
	const ids = new Set(entries.map((entry) => (entry as { model_id: string }).model_id));
	catalog.items = catalog.items.filter((item) => !ids.has(String(item.model_id)));
	catalog.items.push(
		...entries.map((entry) => ({ output_schema: { type: "object" }, ...entry }) as never),
	);
	return JSON.stringify(catalog);
}

function pinnedEntry(model: string) {
	const entry = pinned.entries.find(({ model_id }) => model_id === model);
	if (!entry) throw new Error(`${model} is not in the pinned catalog.`);
	return entry;
}

function imageEntry(model_id: string, billing: Record<string, unknown>) {
	const route = { category: "image", service_type: "generate", execution_mode: "async" };
	return { model_id, ...route, status: "stable", input_schema: { type: "object" }, billing };
}

const derivedRates = (rates: Readonly<Record<string, unknown>>) =>
	Object.fromEntries(Object.entries(rates).filter(([key]) => !shipped.includes(key)));
/** IDs Poyo.ai retired: no row queues them, so the collector prices none of their keys. */
const retiredModels = new Set(retiredPoyoVideoPages.flatMap(({ models }) => models));
/** Rates or digests without those of retired IDs. */
const current = <T>(entries: Readonly<Record<string, T>>) =>
	Object.fromEntries(
		Object.entries(entries).filter(([key]) => !retiredModels.has(key.split(":")[0])),
	);
/** Text-to-image operations of some models: their rate keys are the bare model IDs. */
const textOf = (models: readonly string[]): DerivedOperation[] =>
	models.map((model) => ({ model, operation: "text-to-image" }));
const keyOf = ({ model, operation }: DerivedOperation) => rateKeyFor(model, operation);
/** Each model's pinned entry once, for operations that share a model ID. */
const entriesOf = (operations: readonly DerivedOperation[]) =>
	[...new Set(operations.map(({ model }) => model))].map(pinnedEntry);
/** Gemini Omni 1.1's flat price with a clip, at the reference row's own basis. */
const omniClipRow = {
	key: { model: "gemini-omni-1.1-flash", operation: "video-reference-to-video" },
	basis: "6e393c94f84b16c978b7833aafef29075104f314ab579f0cd2baf4acff10f2e2",
} as const;
const omniClipRate = {
	"gemini-omni-1.1-flash:video-reference-to-video": {
		kind: "per-request-table",
		table: { "360p": "120", "720p": "120", "1080p": "120", "4k": "180" },
	},
};
const collectorRows = [...queueRows, ...videoQueueRows, poyoLayerRow, omniClipRow];
/** G8's frame rates: H3 Max's whole per-second table, its reference term zero outside reference mode. */
const h3MaxFrameRate = {
	kind: "per-second-table",
	table: { "1080p": "32", "480p": "10", "768p": "16" },
} as const;
const turboFrameRate = {
	kind: "per-second-table",
	table: { "1080p": "16", "480p": "5", "768p": "8" },
} as const;
const seedanceFlashFrameRate = {
	kind: "per-second-table",
	table: { "480p": "18.5", "720p": "41" },
} as const;
/** C1. Grok adds its starting image once on top of the selected tier. */
const c1Rates = {
	"grok-imagine-video-1.5:first-frame-to-video": {
		kind: "per-second-frame-table",
		table: { "480p": "14.5", "720p": "25", "1080p": "45" },
		perImage: "2",
	},
	"happy-horse:first-frame-to-video": {
		kind: "per-second-table",
		table: { "1080p": "32", "720p": "16" },
	},
	"happy-horse-1.1:first-frame-to-video": {
		kind: "per-second-table",
		table: { "1080p": "28", "720p": "22" },
	},
};
const g8Rates: Record<string, unknown> = {
	...Object.fromEntries(
		["happywan", "happywan-prime"].flatMap((model) =>
			["", ":first-frame-to-video", ":first-and-last-frame-to-video", ":reference-to-video"].map(
				(suffix) => [
					model + suffix,
					{
						kind: "per-second-table",
						table:
							model === "happywan"
								? { "480p": "8", "720p": "16", "1080p": "32" }
								: { "480p": "12.24", "720p": "25.2", "1080p": "50.4" },
					},
				],
			),
		),
	),
	"veo3.1-fast-official:first-and-last-frame-to-video":
		derivedRatesFixture.rates["veo3.1-fast-official"],
	"veo3.1-fast-official:reference-to-video": derivedRatesFixture.rates["veo3.1-fast-official"],
	"veo3.1-quality-official:first-and-last-frame-to-video":
		derivedRatesFixture.rates["veo3.1-quality-official"],
	"veo3.1-quality-official:reference-to-video":
		derivedRatesFixture.rates["veo3.1-quality-official"],
	// Runway G8b bills by duration on its own rate key.
	"runway-gen-4.5:reference-to-video": {
		kind: "per-request-table",
		table: { "5": "75", "10": "150" },
	},
	"flux-3.1/reference-to-video:reference-to-video": {
		kind: "per-second-table",
		table: { "720p": "26", "1080p": "46" },
	},
	"flux-3.1/image-to-video:first-frame-to-video": flux31TextRates["flux-3.1/text-to-video"],
	"h3-max:first-frame-to-video": h3MaxFrameRate,
	"h3-max:first-and-last-frame-to-video": h3MaxFrameRate,
	// T5: the input-following rows without a ratio.
	"h3-max-turbo:first-frame-to-video": turboFrameRate,
	"h3-max-turbo:first-and-last-frame-to-video": turboFrameRate,
	"kling-4.0-flash:first-frame-to-video": { kind: "per-second-table", table: { "720p": "18.8" } },
	"pixverse-v6-max:first-frame-to-video": {
		kind: "per-second-table",
		table: {
			"1080p": { false: "17.6", true: "22.4" },
			"360p": { false: "4.8", true: "7.2" },
			"540p": { false: "7.2", true: "8.8" },
			"720p": { false: "8.8", true: "12" },
		},
	},
	"seedance-2.5-flash:first-frame-to-video": seedanceFlashFrameRate,
	"seedance-2.5-flash:first-and-last-frame-to-video": seedanceFlashFrameRate,
	// T6: each bills as its text-to-video, or, for a frame-only ID, as its text sibling does.
	...Object.fromEntries(
		(
			[
				[
					"flux-3-max/image-to-video",
					["first-frame-to-video", "first-and-last-frame-to-video"],
					"flux-3-max/text-to-video",
				],
				["flux-3/image-to-video", ["first-frame-to-video"], "flux-3/text-to-video"],
				[
					"flux-3/first-last-frame-to-video",
					["first-and-last-frame-to-video"],
					"flux-3/text-to-video",
				],
				["ltx-2.5-fast", ["first-frame-to-video", "first-and-last-frame-to-video"]],
				["ltx-2.5-pro", ["first-frame-to-video", "first-and-last-frame-to-video"]],
				["seedance-2-mini", ["first-frame-to-video", "first-and-last-frame-to-video"]],
				["seedance-2.5", ["first-frame-to-video", "first-and-last-frame-to-video"]],
				[
					"wan2.7-image-to-video",
					["first-frame-to-video", "first-and-last-frame-to-video"],
					"wan2.7-text-to-video",
				],
				[
					"wan3.0-image-to-video",
					["first-frame-to-video", "first-and-last-frame-to-video"],
					"wan3.0-text-to-video",
				],
				// T7 adds Seedance 2's first and last frame, and the Gemini rows. Seedance 1.5 Pro's left
				// at its retirement (31c3c39), and Veo 3.1 Fast's and Quality's first and last frames at
				// theirs (2026-12-10).
				["seedance-2", ["first-frame-to-video", "first-and-last-frame-to-video"]],
				["gemini-omni-1.1-flash", ["first-frame-to-video", "first-and-last-frame-to-video"]],
				["gemini-omni-1.2-flash", ["first-frame-to-video", "first-and-last-frame-to-video"]],
				["seedance-2-fast", ["first-frame-to-video", "first-and-last-frame-to-video"]],
				// G8b T6: the declared and open-absent reference rows bill as their text-to-video does.
				["happy-horse", ["first-frame-to-video", "reference-to-video"]],
				["happy-horse-1.1", ["first-frame-to-video", "reference-to-video"]],
				["seedance-2-fast", ["reference-to-video"]],
				["wan2.7-reference-to-video", ["reference-to-video"], "wan2.7-text-to-video"],
				// G8b T7: the closed-absent reference rows.
				["gemini-omni-1.1-flash", ["reference-to-video"]],
				["gemini-omni-1.2-flash", ["reference-to-video"]],
				["kling-4.0-flash", ["reference-to-video"]],
				["seedance-2.5-flash", ["reference-to-video"]],
				// Wan 3.0's reference row, on Alibaba Cloud's reference-mode ratio.
				["wan3.0-reference-to-video", ["reference-to-video"], "wan3.0-text-to-video"],
				// Seedance 2.0's, 2.0 Mini's and 2.5's, on Runway's and BytePlus' pages (2026-12-10).
				["seedance-2", ["reference-to-video"]],
				["seedance-2-mini", ["reference-to-video"]],
				["seedance-2.5", ["reference-to-video"]],
			] as [string, string[], string?][]
		).flatMap(([model, operations, sibling = model]) =>
			operations.map((operation) => [
				`${model}:${operation}`,
				(derivedRatesFixture.rates as Record<string, unknown>)[sibling],
			]),
		),
	),
	// Wan 3.0 Prime's image and reference IDs bill their own table, the same shape as its text
	// sibling's.
	...Object.fromEntries(
		[
			"wan3.0-prime-image-to-video:first-frame-to-video",
			"wan3.0-prime-image-to-video:first-and-last-frame-to-video",
			"wan3.0-prime-reference-to-video:reference-to-video",
		].map((key) => [
			key,
			{ kind: "per-second-table", table: { "1080p": "56", "480p": "13.6", "720p": "28" } },
		]),
	),
};
/** The 29 rates G7c adds to the published feed (catalog engine spec, "Pricing"). */
const g7cRates = Object.fromEntries(
	Object.entries(g7cFixture.rates).filter(([key]) => g7cRateKeys.includes(key)),
) as Readonly<Record<string, unknown>>;
/** The queued operations whose price stays unknown, each with its named disposition. */
const unknownForGood: readonly DerivedOperation[] = [
	...textOf(["flux-dev", "flux-schnell", "mai-image-2.6", "mai-image-2.6-flash"]),
	...textOf(["mai-image-2.7", "mai-image-2.7-flash", "gpt-image-2.6-fixed"]),
	...[
		"flux-dev",
		"mai-image-2.6",
		"mai-image-2.6-flash",
		"mai-image-2.7",
		"mai-image-2.7-flash",
	].map((model): DerivedOperation => ({ model, operation: "reference-image-edit" })),
	// G8b: H3 Max's reference tokens are computed on Poyo.ai's server, until it publishes how, and
	// Grok states no formula for its reference images.
	{ model: "h3-max", operation: "reference-to-video" },
	{ model: "grok-imagine-video-1.5", operation: "reference-to-video" },
	{ model: "magi-2", operation: "reference-to-video" },
	// Nano Banana 3's catalog and model page disagree on its 4K and 8K rates (2026-12-10).
	{ model: "nano-banana-3", operation: "text-to-image" },
	{ model: "nano-banana-3", operation: "reference-image-edit" },
];
const namedGap = ({ model, operation }: DerivedOperation): [string, string] => {
	const disposition = unpricedFor(model, operation);
	if (!disposition) throw new Error(`${model} ${operation} has no named disposition.`);
	return [rateKeyFor(model, operation), `${disposition.slice}: ${disposition.reason}`];
};

test("the collector reads each operation once, scoped by model and operation outside text", () => {
	expect(rateKeyFor("gpt-4o-image", "text-to-image")).toBe("gpt-4o-image");
	expect(rateKeyFor("h3-max-turbo", "text-to-video")).toBe("h3-max-turbo");
	expect(rateKeyFor("gpt-4o-image", "reference-image-edit")).toBe(
		"gpt-4o-image:reference-image-edit",
	);
	expect(rateKeyFor("bria-rmbg-3.0", "image-background-removal")).toBe(
		"bria-rmbg-3.0:image-background-removal",
	);
	const pairs = collectorRows.map(({ key }) => `${key.model} ${key.operation}`);
	expect(derivedOperations.map(({ model, operation }) => `${model} ${operation}`)).toEqual([
		...new Set(pairs),
	]);
	const keys = new Set(derivedOperations.map(keyOf));
	expect(keys.size).toBe(derivedOperations.length);
	expect(videoQueueRows.every(({ rateKey }) => rateKey === null || keys.has(rateKey))).toBe(true);
});

test("rates each operation whose billing fits a kind exactly and binds the row's own basis", async () => {
	const gaps: [string, string][] = [];
	const { feed, basis } = await collectPoyoPricing(
		source(withEntries(entriesOf(derivedOperations))).fetch,
		license,
		(key, reason) => gaps.push([key, reason]),
		clock,
	);
	const perRequest = (credits: string) => ({ kind: "per-request", credits });
	const derived = derivedRates(feed.rates);
	// The 13 rates published at 053ca47 stay byte-identical; every queued row with a reviewed form
	// adds its pinned rate, G7c its 29 and G8 H3 Max's two frame rates.
	const fixtureRates = derivedRatesFixture.rates as Readonly<Record<string, unknown>>;
	const keys = derivedOperations.map(keyOf);
	const formed = Object.fromEntries(
		keys.flatMap((key) => (key in fixtureRates ? [[key, fixtureRates[key]]] : [])),
	);
	expect(Object.keys(formed).length).toBeGreaterThan(0);
	const translatorKey = "poyo-ai/image-translator:image-translation";
	expect(basis.digests[translatorKey]).toBe(
		"81b8ddc10139cbd3e4750dc7d5a2ccd3f862b6ab3ab784bb62f350481e61c9ac",
	);
	expect(derived).toEqual({
		[translatorKey]: perRequest("10"),
		...formed,
		...layerRate,
		...omniClipRate,
		...klingSetRate,
		...klingAndHailuoRates,
		...kling4Rates,
		...secondRates,
		"seedance-2.6": seedance26Rate,
		...museVideoRates,
		...kling45Rates,
		...pixverseRates,
		...flux31TextRates,
		...singleImageRates,
		...singleImageEditRates,
		"flux-3-klein": {
			kind: "per-image-by-resolution",
			resolutions: { "1K": "1.8", "2K": "2.8", "4K": "7.2" },
		},
		"gpt-4o-image": perRequest("4"),
		"gpt-image-1.5": perRequest("2"),
		"kling-o3-image": {
			kind: "per-request-by-resolution",
			resolutions: { "1K": "3.5", "2K": "3.5", "4K": "7" },
		},
		"nano-banana-2": perRequest("8"),
		"nano-banana-pro": {
			kind: "per-request-by-resolution",
			resolutions: { "1K": "18", "2K": "18", "4K": "35" },
		},
		"qwen-image-2.1": { kind: "per-request-by-resolution", resolutions: { "1K": "6", "2K": "10" } },
		"seedream-4": perRequest("5"),
		"seedream-4.5": perRequest("5"),
		"seedream-5.0-flash": perRequest("4"),
		"seedream-5.0-lite": perRequest("5"),
		// Seedream 5.0 Pro's text and edit share one fixed charge per request.
		"seedream-5.0-pro": perRequest("15"),
		"seedream-5.0-pro-edit:reference-image-edit": perRequest("15"),
		"wan-2.7-image": perRequest("4.2"),
		"wan-2.7-image-pro": perRequest("10.5"),
		"wan2.2-text-to-video-fast": {
			kind: "per-request-by-resolution",
			resolutions: { "480p": "6", "720p": "12" },
		},
		...g7cRates,
		"ideogram-v4.6-edit:localized-mask-image-edit":
			g7cRates["ideogram-v4.6-edit:reference-image-edit"],
		...g8Rates,
		...c1Rates,
	});
	// Every other queued operation has its named disposition, keyed as its rate would be.
	const byKey = ([a]: [string, string], [b]: [string, string]) => (a < b ? -1 : 1);
	expect(gaps.toSorted(byKey)).toEqual(unknownForGood.map(namedGap).toSorted(byKey));
	// An unchanged entry's digest is the projection's basis, so its rate applies to the row.
	expect(basis.digests).toEqual(
		Object.fromEntries(
			collectorRows.flatMap(({ key, basis }) => {
				const rateKey = rateKeyFor(key.model, key.operation);
				return rateKey in derived ? [[rateKey, basis]] : [];
			}),
		),
	);
	expect(basis.revision).toBe(feed.revision);
	expect(basis.feedSha256).toBe(sha256(canonicalJson(decodePoyoPricingFeed(feed))));
	expect(basis.feedSha256).not.toBe(sha256(`${canonicalJson(feed)}\n`));
});

test("normalises tier keys and reports every other billing as a gap with its reason", async () => {
	const none = { credits: null, input_credits: null, output_credits: null };
	const tiers = (resolution_credits: Record<string, number>) => ({
		type: "tiered",
		unit: "request",
		...none,
		formula: "resolution_credits[resolution]",
		resolution_credits,
	});
	const entries = [
		imageEntry("star-tiers", tiers({ "480*832": 2, "832*480": 2.5 })),
		imageEntry("fixed-image", { type: "fixed", unit: "image", credits: 2 }),
		imageEntry("case-tiers", tiers({ "1080p": 2, "1080P": 3 })),
		imageEntry("unreviewed-field", { type: "fixed", unit: "request", credits: 2, minimum: 1 }),
		imageEntry("zero-tier", tiers({ "1K": 0 })),
		pinnedEntry("flux-schnell"),
	];
	const gaps: [string, string][] = [];
	const { feed, basis } = await collectPoyoPricing(
		source(withEntries(entries)).fetch,
		license,
		(model, reason) => gaps.push([model, reason]),
		clock,
		"",
		textOf([...entries.map(({ model_id }) => model_id), "missing-model"]),
	);
	expect(derivedRates(feed.rates)).toEqual({
		"star-tiers": {
			kind: "per-request-by-resolution",
			resolutions: { "480x832": "2", "832x480": "2.5" },
		},
	});
	const unfit = "Its billing does not fit a rate kind Siluet quotes.";
	expect(gaps).toEqual([
		["fixed-image", unfit],
		["case-tiers", "Two of its resolution tiers normalise to the same key."],
		["unreviewed-field", unfit],
		["zero-tier", "The rate is outside the reviewed positive decimal format."],
		namedGap({ model: "flux-schnell", operation: "text-to-image" }),
		["missing-model", "The model is missing from the complete catalog."],
	]);
	expect(Object.keys(basis.digests)).toEqual(["star-tiers"]);
});

test("an older build keeps a feed with new kinds, 2K tiers and a three-level table, and quotes none of them", async () => {
	const { feed } = await collectPoyoPricing(
		source(withEntries([pinnedEntry("kling-o3-image")])).fetch,
		license,
		undefined,
		clock,
		"",
		textOf(["kling-o3-image"]),
	);
	const table = { kind: "per-image-by-quality", table: { "2K": { low: "12", medium: "16" } } };
	// seedance-1.5-pro's three dimensions: four levels, the deepest an older reader keeps.
	const seedance = {
		kind: "per-request-table",
		table: {
			false: { "480p": { "4": "9", "8": "18", "12": "21" } },
			true: { "480p": { "4": "18", "8": "36", "12": "42" } },
		},
	};
	const wire = JSON.parse(
		JSON.stringify({
			...feed,
			rates: { ...feed.rates, "grok-imagine-image-2.0": table, "seedance-1.5-pro": seedance },
		}),
	);
	const decoded = decodePoyoPricingFeed(wire);
	expect<unknown>(decoded?.rates["kling-o3-image"]).toEqual(feed.rates["kling-o3-image"]);
	expect<unknown>(decoded?.rates["grok-imagine-image-2.0"]).toEqual(table);
	expect<unknown>(decoded?.rates["seedance-1.5-pro"]).toEqual(seedance);
	const now = Date.parse(confirmedAt);
	const request = { provider: "poyo", operation: "generate", sourceCount: 0, count: 1 };
	for (const model of ["kling-o3-image", "grok-imagine-image-2.0"]) {
		const options = { resolution: "2K" };
		expect(estimatePrice(wire, { ...request, model, options, retryLimit: 0 }, now)).toMatchObject({
			status: "unknown",
		});
	}
	const zImage = { ...request, model: "z-image", options: { size: "1:1" }, retryLimit: 0 };
	expect(estimatePrice(wire, zImage, now)).toMatchObject({ status: "known", perRequest: "3.25" });
});

test("refuses a handoff over the environment cap and a basis over its own limit", async () => {
	const fixed = (model: string) =>
		imageEntry(model, { type: "fixed", unit: "request", credits: 1 });
	const keys = (count: number, length: number) =>
		Array.from({ length: count }, (_, index) => `m${String(index).padStart(length - 1, "0")}`);
	for (const [models, message] of [
		[keys(900, 128), "The PoYo pricing handoff exceeds 120 KiB."],
		[keys(300, 60), "The PoYo price basis exceeds 32 KiB."],
	] as const) {
		const upstream = source(withEntries(models.map(fixed))).fetch;
		await expect(
			collectPoyoPricing(upstream, license, undefined, clock, "", textOf(models)),
		).rejects.toThrow(message);
	}
	const fits = keys(200, 60);
	const { basis } = await collectPoyoPricing(
		source(withEntries(fits.map(fixed))).fetch,
		license,
		undefined,
		clock,
		"",
		textOf(fits),
	);
	expect(Object.keys(basis.digests)).toHaveLength(200);
});

describe("reviewed price forms", () => {
	const fixtureRates = derivedRatesFixture.rates as Readonly<Record<string, unknown>>;
	const formOperation = (form: PriceForm): DerivedOperation => ({
		model: form.model,
		operation: form.operation ?? "text-to-image",
	});
	const formOperations = priceForms.map(formOperation);
	const formKeys = formOperations.map(keyOf);
	const entryDigest = (model: string) => {
		const { billing, input_schema } = pinnedEntry(model);
		return sha256(catalogJson({ billing, input_schema }));
	};
	const collect = (entries: readonly object[], keys: readonly DerivedOperation[], gaps?: Gap) =>
		collectPoyoPricing(source(withEntries(entries)).fetch, license, gaps, clock, "", keys);
	const gapsOf = async (entries: readonly object[], keys: readonly DerivedOperation[]) => {
		const gaps: [string, string][] = [];
		await collect(entries, keys, (model, reason) => gaps.push([model, reason]));
		return gaps;
	};

	test("a Kling sound price that disagrees with the page gaps only paired frames", async () => {
		const model = "kling-3.0/standard";
		const pair = { model, operation: "first-and-last-frame-to-video" } as const;
		const changed = drifted(model, (billing) => {
			table(billing, "sound_credits").true = 40;
		});
		expect(await gapsOf([changed], [{ model, operation: "text-to-video" }, pair])).toEqual([
			[keyOf(pair), "A reviewed billing value changed."],
		]);
	});

	test("Kling O3 Standard frame pricing requires the reviewed catalog entry", async () => {
		const model = "kling-o3/standard";
		const frames = [
			{ model, operation: "first-frame-to-video" },
			{ model, operation: "first-and-last-frame-to-video" },
		] as const;
		const entry = pinnedEntry(model);
		for (const frame of frames) {
			const { feed, basis } = await collect([entry], [frame]);
			expect(derivedRates(feed.rates)).toEqual({ [keyOf(frame)]: klingO3StandardRate });
			expect(basis.digests).toEqual({ [keyOf(frame)]: entryDigest(model) });
		}
		for (const changed of [
			{ ...entry, input_schema: { ...entry.input_schema, title: "Changed" } },
			drifted(model, (b) => {
				table(b, "sound_credits").true = 16;
			}),
		]) {
			const { feed, basis } = await collect(
				[changed],
				[{ model, operation: "text-to-video" }, ...frames],
			);
			expect(feed.rates[model]).toBeDefined();
			for (const frame of frames) {
				expect(feed.rates[keyOf(frame)]).toBeUndefined();
				expect(basis.digests[keyOf(frame)]).toBeUndefined();
			}
		}
	});

	test("Hailuo 2.3 publishes a separate first-frame table and requires the reviewed input and billing", async () => {
		const model = "hailuo-2.3";
		const start = { model, operation: "first-frame-to-video" } as const;
		const entry = pinnedEntry(model);
		const { feed, basis } = await collect([entry], [start]);
		const rateKey = keyOf(start);
		expect(derivedRates(feed.rates)).toEqual({ [rateKey]: hailuo23Rate });
		expect(basis.digests).toEqual({ [rateKey]: entryDigest(model) });
		for (const changed of [
			{ ...entry, input_schema: { ...entry.input_schema, title: "Changed" } },
			drifted(model, (billing) => {
				table(billing, "price_table")["1080p"] = { "6": 61 };
			}),
		]) {
			const drift = await collect([changed], [start]);
			expect(drift.feed.rates[rateKey]).toBeUndefined();
			expect(drift.basis.digests[rateKey]).toBeUndefined();
		}
	});

	test("Kling 2.1 Standard prices only the reviewed first-frame duration table", async () => {
		const model = "kling-2.1/standard";
		const start = { model, operation: "first-frame-to-video" } as const;
		const entry = pinnedEntry(model);
		const { feed, basis } = await collect([entry], [start, { model, operation: "text-to-video" }]);
		expect<unknown>(feed.rates[keyOf(start)]).toEqual(
			klingAndHailuoRates["kling-2.1/standard:first-frame-to-video"],
		);
		expect(feed.rates[model]).toBeUndefined();
		expect(basis.digests[keyOf(start)]).toBe(entryDigest(model));
		for (const changed of [
			{ ...entry, input_schema: { ...entry.input_schema, title: "Changed" } },
			drifted(model, (b) => {
				table(b, "duration_credits")["10"] = 61;
			}),
		]) {
			const collected = await collect([changed], [start]);
			expect(collected.feed.rates[keyOf(start)]).toBeUndefined();
			expect(collected.basis.digests[keyOf(start)]).toBeUndefined();
		}
	});

	test("a changed translation price no longer matches the reviewed billing digest", async () => {
		const row = queueRows.find(({ key }) => key.operation === "image-translation");
		if (!row?.rateKey) throw new Error("Missing translator rate");
		const changed = drifted(row.key.model, (billing) => {
			billing.credits = 11;
		});
		const { feed, basis } = await collect([changed], [row.key]);
		expect(feed.rates[row.rateKey]).toEqual({ kind: "per-request", credits: "11" });
		expect(basis.digests[row.rateKey]).not.toBe(row.basis);
		const input = { image_urls: ["https://example.com/image.png"], target_language: "ja" };
		expect(
			estimateDerivedPrice({ poyo: feed, poyoBasis: basis }, row, input, clock()),
		).toMatchObject({
			status: "unknown",
			reason: "rate-unavailable",
		});
	});

	test.each([
		["magi-2", "text-to-video", 4, 30, ["56", "70", "420"]],
		["kling-3.0-turbo/standard", "text-to-video", 3, 15, ["51", "85", "255"]],
		["kling-3.0-turbo/standard", "first-frame-to-video", 3, 15, ["51", "85", "255"]],
		["kling-3.0-turbo/pro", "text-to-video", 3, 15, ["66", "110", "330"]],
	] as const)(
		"requested seconds for %s %s bind the sent duration alone",
		async (model, operation, min, max, totals) => {
			expect(priceFormFor(model, "text-to-image")).toBeUndefined();
			for (const other of [
				"reference-to-video",
				"first-frame-to-video",
				"first-and-last-frame-to-video",
			] as const)
				if (model !== "kling-3.0-turbo/standard" || other !== "first-frame-to-video")
					expect(priceFormFor(model, other)).toBeUndefined();
			const key = { model, operation };
			expect(priceFormFor(model, operation)).toBeDefined();
			const rateKey = keyOf(key);
			const row = videoQueueRows.find((r) => r.rateKey === rateKey);
			if (!row) throw new Error(rateKey);
			const { feed, basis } = await collect([pinnedEntry(model)], [key]);
			expect<unknown>(decodeUnfamiliarRate(feed.rates[rateKey])).toEqual(secondRates[rateKey]);
			expect(row.price).toEqual({ dims: [], seconds: "duration" });
			const feeds = { poyo: feed, poyoBasis: basis };
			const framing =
				operation === "first-frame-to-video"
					? { prompt: "Fly", image_urls: ["https://example.com/start.jpg"] }
					: { aspect_ratio: "16:9" };
			for (const audio of model === "magi-2" ? [true, false] : [undefined]) {
				const input = {
					...framing,
					...(audio !== undefined
						? { generate_audio: audio, resolution: "1080p" }
						: { enable_safety_checker: false }),
				};
				for (const [i, duration] of [min, 5, max].entries()) {
					expect(estimateDerivedPrice(feeds, row, { ...input, duration }, clock())).toMatchObject({
						status: "known",
						perRequest: totals[i],
					});
				}
				expect(estimateDerivedPrice(feeds, row, input, clock()).status).toBe("unknown");
				for (const duration of [null, "5", 0, min - 1, 5.5, max + 1])
					expect(estimateDerivedPrice(feeds, row, { ...input, duration }, clock()).status).toBe(
						"unknown",
					);
			}
			const entry = pinnedEntry(model);
			const field = model === "magi-2" ? "credits_per_second" : "credits_per_unit";
			for (const changed of [
				{ ...entry, input_schema: { ...entry.input_schema, title: "Changed" } },
				drifted(model, (b) => {
					b[field] = 23;
				}),
				drifted(model, (b) => {
					b.formula = "duration * 23";
					b[field] = 23;
				}),
				drifted(model, (b) => {
					b.extra = null;
				}),
				drifted(model, (b) => {
					delete b.input_credits;
				}),
				drifted(model, (b) => {
					b.unit = "request";
				}),
			]) {
				const drift = await collect([changed], [key]);
				expect(drift.feed.rates[rateKey]).toBeUndefined();
				expect(drift.basis.digests[rateKey]).toBeUndefined();
			}
		},
	);

	test("Grok requires its own paired rate, slot and request shape", async () => {
		const model = "grok-imagine-video-1.5";
		const rateKey = "grok-imagine-video-1.5:first-frame-to-video";
		const row = videoQueueRows.find((r) => r.rateKey === rateKey);
		if (!row) throw new Error(rateKey);
		const { feed, basis } = await collect(
			[pinnedEntry(model)],
			derivedOperations.filter((k) => k.model === model),
		);
		expect(decodeUnfamiliarRate(c1Rates[rateKey])).toEqual(c1Rates[rateKey]);
		expect(feed.rates[model]).toMatchObject({ kind: "per-second-table" });
		expect(feed.rates[`${model}:reference-to-video`]).toBeUndefined();
		const entry = pinnedEntry(model);
		for (const changed of [
			{ ...entry, input_schema: { ...entry.input_schema, title: "Changed" } },
			drifted(model, (b) => {
				b.input_image_credits = 3;
			}),
			drifted(model, (b) => {
				b.resolution_credits = { "480p": 14.5, "720p": 25 };
			}),
		]) {
			const drift = await collect([changed], [{ model, operation: "first-frame-to-video" }]);
			expect(drift.feed.rates[rateKey]).toBeUndefined();
			expect(drift.basis.digests[rateKey]).toBeUndefined();
		}
		const feeds = { poyo: feed, poyoBasis: basis };
		const input = {
			resolution: "720p",
			duration: 15,
			image_urls: ["https://example.com/image.jpg"],
		};
		for (const invalid of [
			{},
			{ poyo: feed },
			{ poyo: feed, poyoBasis: { ...basis, revision: "bad" } },
		])
			expect(estimateDerivedPrice(invalid, row, input, clock()).status).toBe("unknown");
		expect(estimateDerivedPrice(feeds, row, input, clock())).toMatchObject({
			status: "known",
			batch: "377",
			maxAttempts: 1,
		});
		for (const bad of [
			...[undefined, [], [""], [" "], ["a", "b"], [{}], "a"].map((image_urls) => ({ image_urls })),
			...[undefined, 0, 1.5, 16, "5"].map((duration) => ({ duration })),
			{ resolution: "1080p" },
			{ resolution: undefined },
			{ reference_image_urls: [] },
		])
			expect(estimateDerivedPrice(feeds, row, { ...input, ...bad }, clock()).status).toBe(
				"unknown",
			);
		for (const target of [
			{ ...row, frames: undefined },
			{ ...row, frames: [] },
			{ ...row, frames: [...(row.frames ?? []), ...(row.frames ?? [])] },
			{ ...row, frames: row.frames?.map((f) => ({ ...f, role: "end" as const })) },
			{ ...row, key: { ...row.key, operation: "reference-to-video" as const } },
			{ ...row, rateKey: model },
			{ ...row, price: undefined },
			{ ...row, basis: "bad" },
		])
			expect(estimateDerivedPrice(feeds, target, input, clock()).status).toBe("unknown");
		const full = c1Rates[rateKey];
		for (const rate of [
			feed.rates[model],
			{ kind: "per-request", credits: "7" },
			{ ...full, perImage: "0" },
			{ ...full, table: { ...full.table, "720p": "0" } },
			{ ...full, table: { "720p": "25" } },
			{ ...full, extra: "1" },
		]) {
			const poyo = decodePoyoPricingFeed({ ...feed, rates: { ...feed.rates, [rateKey]: rate } });
			expect(poyo?.rates[rateKey]).toEqual(rate);
			expect(estimateDerivedPrice({ poyo, poyoBasis: basis }, row, input, clock()).status).toBe(
				"unknown",
			);
		}
	});

	test("requested seconds reject an unbound, mismatched or unfamiliar rate", async () => {
		const model = "magi-2";
		const row = videoQueueRows.find((r) => r.rateKey === model);
		if (!row) throw new Error(model);
		const { feed, basis } = await collect(
			[pinnedEntry(model)],
			[{ model, operation: "text-to-video" }],
		);
		const feeds = { poyo: feed, poyoBasis: basis };
		const input = { duration: 5 };
		expect(estimateDerivedPrice(feeds, row, input, clock()).status).toBe("known");
		for (const target of [
			{ ...row, price: undefined },
			{ ...row, price: { dims: [], seconds: "other" } },
			{ ...row, price: { dims: [], seconds: "duration", references: [] } },
			{ ...row, price: { dims: ["resolution"], seconds: "duration" } },
			{ ...row, key: { ...row.key, model: "kling-3.0-turbo/pro" } },
			{ ...row, rateKey: `${model}:reference-to-video` },
			{ ...row, key: { ...row.key, operation: "text-to-image" as const } },
			{ ...row, key: { ...row.key, operation: "reference-to-video" as const } },
			{ ...row, key: { ...row.key, operation: "first-frame-to-video" as const } },
			{ ...row, basis: "changed" },
		])
			expect(estimateDerivedPrice(feeds, target, input, clock()).status).toBe("unknown");
		for (const wire of [
			"image_urls",
			"reference_image_urls",
			"video_urls",
			"reference_audio_urls",
			"multi_prompt",
		])
			expect(
				estimateDerivedPrice(feeds, row, { ...input, [wire]: ["unexpected"] }, clock()).status,
			).toBe("unknown");
		for (const rate of [
			{ kind: "per-second", credits: "0" },
			{ kind: "per-second", credits: "14", extra: "1" },
			{ kind: "per-second", credits: { value: "14" } },
			{ kind: "per-request", credits: "14" },
			{ kind: "per-second-table", table: { "720p": "14" } },
		]) {
			const decoded = decodePoyoPricingFeed({ ...feed, rates: { ...feed.rates, [model]: rate } });
			expect<unknown>(decoded?.rates[model]).toEqual(rate);
			// A fixed rate could otherwise fall through to ordinary pricing on an unbound row.
			if (rate.kind === "per-request")
				expect(
					estimateDerivedPrice(
						{ ...feeds, poyo: decoded },
						{ ...row, price: undefined },
						input,
						clock(),
					).status,
				).toBe("unknown");
			expect(estimateDerivedPrice({ ...feeds, poyo: decoded }, row, input, clock()).status).toBe(
				"unknown",
			);
		}
		expect(estimateDerivedPrice({ poyo: feed }, row, input, clock()).status).toBe("unknown");
		expect(estimateDerivedPrice(feeds, row, input, clock() + 30 * 86400000).status).toBe("unknown");
	});

	test("M7 quotes the layer cap with one input charge while the settlement rule matches", async () => {
		const { key, rateKey } = poyoLayerRow;
		const { feed, basis } = await collect([pinnedEntry(key.model)], [key]);
		// Layerize retains the reviewed billing and input schema at 0460d4a.
		expect(bundledFeed.rates).toMatchObject(layerRate);
		expect(bundledBasis.digests).toMatchObject({ [rateKey]: entryDigest(key.model) });
		const input = {
			resolution: "2K",
			max_images: 2,
			image_urls: ["https://example.com/image.png"],
		};
		expect(
			estimateDerivedPrice({ poyo: feed, poyoBasis: basis }, poyoLayerRow, input, clock()),
		).toMatchObject({
			status: "maximum",
			perRequest: "15.6",
			images: { count: 2, each: "7", references: { count: 1, each: "1.6" } },
		});
		const changed = drifted(key.model, (billing) => {
			parameters(billing).output_image_count = "charged at max_images even if fewer are returned";
		});
		const drift = await collect([changed], [key]);
		expect(drift.feed.rates[rateKey]).toBeUndefined();
		expect(drift.basis.digests[rateKey]).toBeUndefined();
	});

	test("Ideogram 4.6 collects only the requested edit key and its paired basis", async () => {
		const model = "ideogram-v4.6-edit";
		const operation = "localized-mask-image-edit";
		const localized = `${model}:${operation}`;
		const ordinary = `${model}:reference-image-edit`;
		const { feed, basis } = await collect([pinnedEntry(model)], [{ model, operation }]);
		expect(derivedRates(feed.rates)).toEqual({ [localized]: g7cRates[ordinary] });
		expect(basis.digests).toEqual({ [localized]: entryDigest(model) });
		expect(priceFormFor(model, operation)?.tier?.rule.auto).toEqual({
			atMost: "4K",
			only: { field: "quality", values: ["very_low"], tier: "2K" },
		});
		expect(priceFormFor("ideogram-v4.5-edit", operation)).toBeUndefined();
	});

	test("each reviewed form emits its pinned rate, every billing cell of its operation, and its digest", async () => {
		// G8b T6 and T7 add four reference-to-video forms each, and Kling 2.5 Turbo Pro and 2.6 two
		// text forms. Wan 3.0's two reference forms take their text siblings'. Seedance 1.5 Pro's
		// three left at its retirement (31c3c39). Kling 3.0 Standard's and Pro's text add two
		// (2026-12-10), and Veo 3.1 Fast's and Quality's text and first-and-last-frame forms leave at
		// their retirement the same day. Host documentation's frame sizes add six that day: Kling O3
		// Standard's and Pro's and Hailuo 02's text, and three Seedance reference forms.
		// Gemini Omni 1.1 adds its price with a clip.
		expect(formOperations).toHaveLength(160);
		expect(new Set(formKeys).size).toBe(formOperations.length);
		const { feed, basis } = await collect(entriesOf(formOperations), formOperations);
		const g7cForms = Object.fromEntries(
			formKeys.flatMap((key) => (key in g7cRates ? [[key, g7cRates[key]]] : [])),
		);
		expect(Object.keys(g7cForms)).toHaveLength(15);
		expect(derivedRates(feed.rates)).toEqual({
			...current(derivedRates(fixtureRates)),
			...layerRate,
			...omniClipRate,
			...klingSetRate,
			...klingAndHailuoRates,
			...kling4Rates,
			...secondRates,
			"seedance-2.6": seedance26Rate,
			...museVideoRates,
			...kling45Rates,
			...pixverseRates,
			...flux31TextRates,
			...singleImageRates,
			...singleImageEditRates,
			...g7cForms,
			"ideogram-v4.6-edit:localized-mask-image-edit":
				g7cRates["ideogram-v4.6-edit:reference-image-edit"],
			...g8Rates,
			...c1Rates,
		});
		expect(basis.digests).toEqual(
			Object.fromEntries(formOperations.map((pair) => [keyOf(pair), entryDigest(pair.model)])),
		);
		// A queued row's basis is its entry's digest, so its rate applies at once.
		for (const row of collectorRows) {
			const key = rateKeyFor(row.key.model, row.key.operation);
			if (formKeys.includes(key)) expect([key, basis.digests[key]]).toEqual([key, row.basis]);
		}
		// A held cell is published too: releasing it never changes a bound rate.
		const seedance = videoQueueRows.find(({ key }) => key.model === "seedance-2.5");
		expect(seedance?.cells?.offered.some((cell) => cell.resolution === "4k")).toBe(false);
		expect(feed.rates["seedance-2.5"]).toMatchObject({ table: { "4k": "251" } });
	});

	test("each of the 29 G7c rates is its pinned billing's whole table, with its entry's digest", async () => {
		const g7cOperations = derivedOperations.filter((pair) => keyOf(pair) in g7cRates);
		expect(g7cOperations).toHaveLength(29);
		const gaps: string[] = [];
		const { feed, basis } = await collect(entriesOf(g7cOperations), g7cOperations, (key) =>
			gaps.push(key),
		);
		expect(gaps).toEqual([]);
		expect(derivedRates(feed.rates)).toEqual(g7cRates);
		expect(basis.digests).toEqual(
			Object.fromEntries(g7cOperations.map((pair) => [keyOf(pair), entryDigest(pair.model)])),
		);
		// Kling's 8K stays in the table while G13b holds the tier.
		expect(g7cRates["kling-4.0-image:reference-image-edit"]).toMatchObject({
			table: { "8K": "32" },
		});
	});

	test("the bundled rates and digests match the pinned catalog", async () => {
		const { feed, basis } = await collect(entriesOf(derivedOperations), derivedOperations);
		const published = derivedRates(bundledFeed.rates);
		// Runway Gen-4.5, Seedance 1.0 Pro, Wan 2.6, Kling 2.5 Turbo Pro and Kling 2.6's text rates
		// were added to the bundle at 30fb3ca when they queued; their billing there matches ec73207's.
		// So were Seedream 5.0 Pro's text and edit rates, and Wan 3.0's two reference rates. Kling
		// 3.0 Standard's and Pro's text rates were added at 31c3c39 when they queued (2026-12-10);
		// Poyo.ai's model page agrees with both. Nano Banana 3's disputed rates are not bundled. The
		// four text rates of Veo 3.1 Fast, Quality and Lite Official and Omni Flash were added at
		// c7d4ccd when their WebM example holds lifted (2026-12-10), as the collector writes them.
		// Kling O3 Standard's and Pro's and Hailuo 02's text rates, and Seedance 2.0's, 2.0 Mini's and
		// 2.5's reference rates, were added at c7d4ccd when host documentation's frame sizes queued
		// them (2026-12-10); Poyo.ai's model pages agree with all six.
		expect(Object.keys(bundledFeed.rates)).toHaveLength(194);
		expect(Object.keys(bundledBasis.digests)).toHaveLength(191);
		expect(Object.keys(bundledFeed.rates).filter((key) => key.startsWith("nano-banana-3"))).toEqual(
			[],
		);
		// The bundle carries G8's frame rates as the collector writes them.
		for (const [key, rate] of Object.entries({ ...g8Rates, ...c1Rates })) {
			expect((bundledFeed.rates as Record<string, unknown>)[key]).toEqual(rate);
			expect(feed.rates[key] as unknown).toEqual(rate);
		}
		// The re-bundles at 31c3c39 and c7d4ccd dropped retired Seedance 1.5 Pro's three rates and
		// digests and Veo 3.1 Fast's and Quality's four.
		const retiredKeys = Object.keys(published).filter((key) => !(key in current(published)));
		expect(retiredKeys).toEqual([]);
		for (const model of ["seedance-1.5-pro", "veo3.1-fast", "veo3.1-quality"])
			expect(Object.keys(feed.rates).filter((key) => key.split(":")[0] === model)).toEqual([]);
		for (const [key, rate] of Object.entries(current(published)))
			expect([key, canonicalJson(feed.rates[key])]).toEqual([key, canonicalJson(rate)]);
		for (const [key, digest] of Object.entries(current(bundledBasis.digests)))
			expect([key, basis.digests[key]]).toEqual([key, digest]);
	});

	test("a model's text and edit forms publish different rates, and neither prices the other's operation", async () => {
		for (const model of [
			"minimax-h3-image",
			"kling-4.0-image",
			"grok-imagine-image-2.0",
			"grok-imagine-image-quality",
		]) {
			const text = priceFormFor(model, "text-to-image");
			const edit = priceFormFor(model, "reference-image-edit");
			expect([model, text?.operation, edit?.operation]).toEqual([
				model,
				undefined,
				"reference-image-edit",
			]);
			expect(priceFormFor(model, "image-background-removal")).toBeUndefined();
			const pairs: DerivedOperation[] = [
				{ model, operation: "text-to-image" },
				{ model, operation: "reference-image-edit" },
			];
			const { feed } = await collect([pinnedEntry(model)], pairs);
			const edited = `${model}:reference-image-edit`;
			expect(canonicalJson(feed.rates[model])).not.toBe(canonicalJson(feed.rates[edited]));
			expect(feed.rates[edited]?.kind).toBe("per-request-reference-table");
		}
		// The edit form is never the text row's, and the text form never the edit's.
		expect(priceFormFor("ideogram-v4.6-edit", "text-to-image")).toBeUndefined();
		expect(priceFormFor("gpt-image-2", "reference-image-edit")).toBeUndefined();
		expect(priceFormFor("h3-max-turbo", "text-to-video")?.model).toBe("h3-max-turbo");
	});

	const drifted = (model: string, change: (billing: Record<string, unknown>) => void) => {
		const entry = structuredClone(pinnedEntry(model)) as { billing: Record<string, unknown> };
		change(entry.billing);
		return entry;
	};
	test.each(Object.entries(singleImageRates))(
		"%s prices only text and edits, and rejects billing drift on both",
		async (model, expected) => {
			const pairs: DerivedOperation[] = [
				{ model, operation: "text-to-image" },
				{ model, operation: "reference-image-edit" },
			];
			expect(priceFormFor(model, "text-to-video")).toBeUndefined();
			expect(priceFormFor(model, "sequential-image-set")).toBeUndefined();
			const entry = pinnedEntry(model);
			const { feed, basis } = await collect([entry], pairs);
			const pages = structuredClone(pageReviews.pages);
			const slug = model.startsWith("flux") ? "flux-3-1-image" : model;
			const faq = pages
				.find(({ url }) => url === `https://poyo.ai/models/${slug}`)
				?.sections?.find(({ from }) => from.includes("How much"));
			if (!faq) throw new Error(model);
			faq.sha256 = "0".repeat(64);
			for (const { operation } of pairs) {
				const key = rateKeyFor(model, operation);
				expect(feed.rates[key]).toEqual(expected);
				expect(basis.digests[key]).toBe(entryDigest(model));
				const form = priceFormFor(model, operation);
				if (!form) throw new Error(key);
				expect(() => formRate(entry, form, pages)).toThrow("pricing FAQ");
			}

			const amounts =
				"resolutions" in expected
					? Object.keys(expected.resolutions).map((tier) => ({
							resolution_credits: { ...entry.billing.resolution_credits, [tier]: 3 },
						}))
					: [{ credits: 2 }];
			for (const change of [
				{ formula: `${entry.billing.formula} + reference_image_count` },
				{ unit: "request" },
				{ input_image_credits: 1 },
				...amounts,
			]) {
				const changed = { ...entry, billing: { ...entry.billing, ...change } };
				const drift = await collect([changed], pairs);
				expect(derivedRates(drift.feed.rates)).toEqual({});
				expect(drift.basis.digests).toEqual({});
			}
		},
	);

	test.each(Object.entries(singleImageRates))(
		"%s quotes every tier regardless of references and needs its own operation in the feed",
		async (model, expected) => {
			const rows = queueRows.filter((row) => row.key.model === model);
			expect(rows.map(({ key }) => key.operation).sort()).toEqual([
				"reference-image-edit",
				"text-to-image",
			]);
			const pairs = rows.map(({ key }) => key);
			const entries = [pinnedEntry(model)];
			const { feed, basis } = await collect(entries, pairs);
			const tiers =
				"resolutions" in expected
					? expected.resolutions
					: { "1K": expected.credits, "2K": expected.credits };
			for (const row of rows) {
				const old = await collect(
					entries,
					pairs.filter(({ operation }) => operation !== row.key.operation),
				);
				const currentFeeds = { poyo: feed, poyoBasis: basis };
				const oldFeeds = { poyo: old.feed, poyoBasis: old.basis };
				const counts = row.key.operation === "text-to-image" ? [0] : [1, 10];
				for (const [resolution, perRequest] of Object.entries(tiers)) {
					for (const count of counts) {
						const input = {
							resolution,
							...(count > 0 && { image_urls: Array(count).fill("https://example.com/image.jpg") }),
						};
						expect(estimateDerivedPrice(currentFeeds, row, input, clock())).toMatchObject({
							status: "known",
							perRequest,
						});
						expect(estimateDerivedPrice(oldFeeds, row, input, clock())).toMatchObject({
							status: "unknown",
							reason: "rate-unavailable",
						});
					}
				}
			}
		},
	);

	test("Seedance 2.6 binds the complete billing block and input schema for Standard text only", async () => {
		const model = "seedance-2.6";
		const entry = pinnedEntry(model);
		const text = [{ model, operation: "text-to-video" }] as const;
		const { feed, basis } = await collect([entry], text);
		expect(derivedRates(feed.rates)).toEqual({ [model]: seedance26Rate });
		expect(basis.digests).toEqual({ [model]: entryDigest(model) });
		expect(priceFormFor(model, "first-frame-to-video")).toBeUndefined();
		expect(priceFormFor(model, "reference-to-video")).toBeUndefined();
		expect(priceFormFor("seedance-2.6-flash", "text-to-video")).toBeUndefined();
		for (const changed of [
			{ ...entry, input_schema: { ...entry.input_schema, required: ["prompt"] } },
			drifted(model, (billing) => {
				parameters(billing).billed_seconds = "output duration";
			}),
		]) {
			const drift = await collect([changed], text);
			expect(drift.feed.rates[model]).toBeUndefined();
			expect(drift.basis.digests[model]).toBeUndefined();
		}
	});

	test("Kling 4.0 pricing binds the held HDR and video rules on all four operations", async () => {
		const model = "kling-4.0";
		const keys = derivedOperations.filter((k) => k.model === model);
		expect(keys).toHaveLength(4);
		for (const entry of [
			drifted(model, (billing) => {
				billing.hdr_credit_rules = { "1080p": 8.5, "4k": 15 };
			}),
			drifted(model, (billing) => {
				parameters(billing).video_input_mode = "changed";
			}),
			drifted(model, (billing) => {
				delete (billing.credit_rules as Record<string, unknown>)["4k"];
			}),
		]) {
			const { feed, basis } = await collect([entry], keys);
			for (const key of Object.keys(kling4Rates)) {
				expect(feed.rates[key]).toBeUndefined();
				expect(basis.digests[key]).toBeUndefined();
			}
		}
	});

	function checkPricingPages(
		entry: ReturnType<typeof pinnedEntry>,
		forms: readonly PriceForm[],
		url: string,
		sections: readonly string[],
	) {
		// formRate checks exact number tokens before it checks the guide.
		const row = catalogRows(withEntries([entry])).get(entry.model_id);
		if (!row) throw new Error(entry.model_id);
		for (const form of forms) expect(formRate(row, form)).toBeDefined();
		for (const section of [...sections, "llms.txt"]) {
			const pages = structuredClone(pageReviews.pages);
			const pin =
				section === "llms.txt"
					? pages.find((page) => page.url === `${url}/llms.txt`)
					: pages
							.find((page) => page.url === url)
							?.sections?.find(({ from }) => from.startsWith(section));
			if (!pin) throw new Error(section);
			pin.sha256 = "0".repeat(64);
			for (const form of forms) expect(() => formRate(row, form, pages)).toThrow("The reviewed");
		}
	}

	async function checkBillingDrift(
		entry: ReturnType<typeof pinnedEntry>,
		forms: readonly PriceForm[],
		changes: readonly object[],
	) {
		for (const change of changes) {
			const changed = { ...entry, billing: { ...entry.billing, ...change } };
			const { feed, basis } = await collect([changed], forms.map(formOperation));
			expect(derivedRates(feed.rates)).toEqual({});
			expect(basis.digests).toEqual({});
		}
	}

	test("Kling 4.5 Preview binds the pricing FAQ, final-output billing, llms.txt and both direct rates", async () => {
		const model = "kling-4.5-preview";
		const forms = priceForms.filter((form) => form.model === model);
		expect(forms.map(({ operation }) => operation)).toEqual([
			"text-to-video",
			"first-frame-to-video",
			"first-and-last-frame-to-video",
		]);
		const entry = pinnedEntry(model);
		checkPricingPages(entry, forms, "https://poyo.ai/models/kling-4-5-preview", [
			"02 How much",
			"Kling · Billed per second",
		]);
		const { parameters, resolution_credits: rates } = entry.billing;
		await checkBillingDrift(entry, forms, [
			{ parameters: { ...parameters, duration: "billed in blocks of five seconds" } },
			{ parameters: { ...parameters, resolution: "draft upgrades are free" } },
			{ unit: "request" },
			{ formula: "resolution_credits[resolution]" },
			{ resolution_credits: { ...rates, "480p": 9 } },
			{ resolution_credits: { ...rates, "1080p": 35 } },
		]);
	});

	test("PixVerse V7 requires both pricing FAQs, llms.txt and the exact billing block", async () => {
		const model = "pixverse-v7";
		const forms = priceForms.filter((form) => form.model === model);
		expect(forms.map(({ operation }) => operation)).toEqual([
			"text-to-video",
			"first-frame-to-video",
			"reference-to-video",
		]);
		const entry = pinnedEntry(model);
		checkPricingPages(entry, forms, "https://poyo.ai/models/pixverse-v7", [
			"02 How much",
			"03 How does",
		]);
		const { parameters, resolution_credits_per_second: rates } = entry.billing;
		await checkBillingDrift(entry, forms, [
			{ parameters: { ...parameters, input_video_seconds: "always zero" } },
			{ parameters: { ...parameters, resolution: "audio costs more" } },
			{ unit: "request" },
			{ formula: "resolution_credits_per_second[resolution] * duration" },
			...Object.keys(rates ?? {}).map((key) => ({
				resolution_credits_per_second: { ...rates, [key]: 1 },
			})),
		]);
	});

	test("Muse Video rates bind all three modes to the source rule and their pricing pages", async () => {
		const model = "muse-video-2";
		const forms = priceForms.filter((form) => form.model === model);
		expect(forms.map(({ operation }) => operation)).toEqual([
			"text-to-video",
			"first-frame-to-video",
			"reference-to-video",
		]);
		const entry = pinnedEntry(model);
		const url = "https://poyo.ai/models/muse-video-2";
		for (const form of forms) {
			const sections = ["03 How much"];
			if (form.operation === "first-frame-to-video") sections.push("02 Image to Video");
			expect(form.pricingFaqs).toHaveLength(sections.length);
			checkPricingPages(entry, [form], url, sections);
		}
		await checkBillingDrift(entry, forms, [
			{ credits_per_second: 15 },
			{ resolution_credits_per_second: { "720p": 15 } },
			{ parameters: { ...entry.billing.parameters, input_video_seconds: "always zero" } },
			{ unit: "request" },
			{ formula: "14.4 * duration" },
		]);
	});

	test("HappyWan Prime rejects swapped tables or missing tiers for every generation operation", async () => {
		const model = "happywan-prime";
		const keys = derivedOperations.filter((k) => k.model === model);
		expect(keys).toHaveLength(4);
		const swapped = drifted(model, (billing) => {
			[billing.input_resolution_credits_per_second, billing.output_resolution_credits_per_second] =
				[billing.output_resolution_credits_per_second, billing.input_resolution_credits_per_second];
		});
		const missingTier = drifted(model, (billing) => {
			Reflect.deleteProperty(billing.output_resolution_credits_per_second as object, "720p");
		});
		const partial = await collect([missingTier], keys);
		for (const op of keys) {
			expect(partial.feed.rates[keyOf(op)]).toBeUndefined();
			expect(partial.basis.digests[keyOf(op)]).toBeUndefined();
		}
		const changedOutput = drifted(model, (billing) => {
			(billing.output_resolution_credits_per_second as Record<string, number>)["720p"] = 15.12;
		});
		expect(await gapsOf([changedOutput], keys)).toEqual(
			keys.map((key) => [keyOf(key), "A reviewed billing value changed."]),
		);
		const gaps = await gapsOf([swapped], keys);
		expect(gaps).toEqual(keys.map((key) => [keyOf(key), "A reviewed billing value changed."]));
		for (const id of ["happywan", "happywan-prime"]) {
			expect(priceFormFor(id, "text-to-image")).toBeUndefined();
			expect(priceFormFor(id, "reference-image-edit")).toBeUndefined();
		}
	});

	const parameters = (billing: Record<string, unknown>) =>
		billing.parameters as Record<string, string>;
	const table = (billing: Record<string, unknown>, field: string) =>
		billing[field] as Record<string, unknown>;

	test.each<[string, string, (billing: Record<string, unknown>) => void, string]>([
		[
			"formula",
			"seedance-2",
			(billing) => {
				billing.formula = "duration * credit_rules[resolution][video_input_mode]";
			},
			"Its billing formula changed.",
		],
		[
			"parameter text",
			"seedance-2",
			(billing) => {
				parameters(billing).billed_seconds = "output duration";
			},
			"Its billing parameter text changed.",
		],
		[
			"unit",
			"wan2.7-text-to-video",
			(billing) => {
				billing.unit = "request";
			},
			"Its billing type or unit changed.",
		],
		[
			"an extra key",
			"veo3.1-lite",
			(billing) => {
				billing.audio_credits = 2;
			},
			"Its billing has a field the reviewed form does not name.",
		],
		[
			"a changed group quote",
			"omni-flash",
			(billing) => {
				parameters(billing).resolution_group = "4k for 4K output; standard for 720p";
			},
			"The parameter text its value map rests on changed.",
		],
		[
			"a missing tier",
			"veo3.1-lite",
			(billing) => {
				delete table(billing, "resolution_credits")["4k"];
			},
			"Its billing lacks a tier the reviewed form names.",
		],
		[
			"an extra tier",
			"seedance-1.0-pro",
			(billing) => {
				table(billing, "price_table")["2k"] = { "5": 50, "10": 100 };
			},
			"Its billing has a tier the reviewed form does not name.",
		],
		[
			"a Hailuo price that disagrees with its page",
			"hailuo-2.3",
			(billing) => {
				table(billing, "price_table")["1080p"] = { "6": 61 };
			},
			"A reviewed billing value changed.",
		],
	])("a one-field drift (%s) gaps the row with its reason", async (_, model, change, reason) => {
		expect(await gapsOf([drifted(model, change)], textOf([model]))).toEqual([[model, reason]]);
	});

	const edit = (model: string): DerivedOperation => ({ model, operation: "reference-image-edit" });
	test.each<[string, DerivedOperation, (billing: Record<string, unknown>) => void, string]>([
		[
			"a maximum's formula",
			{ model: "gpt-image-2.5-flare", operation: "text-to-image" },
			(billing) => {
				billing.formula = "price_table[billing_resolution][quality]";
			},
			"Its billing formula changed.",
		],
		[
			"a maximum's settlement",
			{ model: "gpt-image-2.6-sunburst", operation: "text-to-image" },
			(billing) => {
				billing.settlement = "The quoted price_table amount is charged.";
			},
			"A reviewed billing value changed.",
		],
		[
			"the tier text a billed-tier rule rests on",
			{ model: "minimax-h3-image", operation: "text-to-image" },
			(billing) => {
				parameters(billing).billing_tier = "resolution for every size";
			},
			"The parameter text its billed tier rests on changed.",
		],
		[
			"an edit's tier text",
			edit("ideogram-v4.6-edit"),
			(billing) => {
				parameters(billing).size = "WIDTHxHEIGHT is 2K up to 4194304 pixels, otherwise 4K.";
			},
			"The parameter text its billed tier rests on changed.",
		],
		[
			"a per-reference charge that is no credit value",
			edit("minimax-h3-image"),
			(billing) => {
				billing.input_image_credits = 0;
			},
			"A reviewed billing value changed.",
		],
		[
			"grok-imagine-image-quality's charge parting from its literal `* 2`",
			edit("grok-imagine-image-quality"),
			(billing) => {
				billing.input_image_credits = 3;
			},
			"A reviewed billing value changed.",
		],
		[
			"an edit's unit",
			edit("kling-4.0-image"),
			(billing) => {
				billing.unit = "request";
			},
			"Its billing type or unit changed.",
		],
		[
			"an extra key",
			edit("grok-imagine-image-2.0"),
			(billing) => {
				billing.mask_credits = 1;
			},
			"Its billing has a field the reviewed form does not name.",
		],
		[
			"a missing tier",
			{ model: "gpt-image-2", operation: "text-to-image" },
			(billing) => {
				delete (table(billing, "price_table").high as Record<string, unknown>)["4K"];
			},
			"Its billing lacks a tier the reviewed form names.",
		],
		[
			"a 4K very_low appearing",
			{ model: "ideogram-v4.6", operation: "text-to-image" },
			(billing) => {
				(table(billing, "size_quality_credits")["4K"] as Record<string, unknown>).very_low = 3.2;
			},
			"Its billing has a tier the reviewed form does not name.",
		],
		[
			"a 2K very_low disappearing",
			edit("ideogram-v4.6-edit"),
			(billing) => {
				delete (table(billing, "size_quality_credits")["2K"] as Record<string, unknown>).very_low;
			},
			"Its billing lacks a tier the reviewed form names.",
		],
		[
			"background removal's formula",
			{ model: "bria-rmbg-3.0", operation: "image-background-removal" },
			(billing) => {
				billing.formula = "credits per request";
			},
			"Its billing formula changed.",
		],
	])(
		"a one-field drift (%s) gaps the G7c operation with its reason",
		async (_, pair, change, reason) => {
			expect(await gapsOf([drifted(pair.model, change)], [pair])).toEqual([[keyOf(pair), reason]]);
		},
	);

	test("grok-imagine-image-quality's per-reference charge is its formula's literal 2", async () => {
		const form = priceFormFor("grok-imagine-image-quality", "reference-image-edit");
		expect(form?.rule.formula).toBe(
			"number_of_images * resolution_credits[resolution] + reference_image_count * 2",
		);
		expect(form?.rule.input_image_credits).toBe(2);
		const pair = edit("grok-imagine-image-quality");
		const { feed } = await collect([pinnedEntry(pair.model)], [pair]);
		expect(feed.rates[keyOf(pair)]).toMatchObject({ perReference: "2" });
	});

	test("a page-bound form gaps its row when the reviewed page changes", () => {
		const form = priceForms.find(({ model }) => model === "happy-horse");
		if (!form?.page) throw new Error("happy-horse has a page-bound form.");
		const entry = pinnedEntry("happy-horse");
		const reviews = pageReviews.pages.map((page) =>
			page.url === form.page?.url ? { ...page, sha256: "0".repeat(64) } : page,
		);
		expect(() => formRate(entry, form, reviews)).toThrow(
			"The reviewed page its mapping rests on changed.",
		);
	});

	test("a form that would need four levels refuses", () => {
		const level = (wire: string) => ({ wire, keys: ["a"] });
		const form = {
			model: "four-levels",
			kind: "per-request-table",
			rule: { type: "parameterized", unit: "request" },
			prices: { field: "table", steps: ["w", "x", "y", "z"].map(level) },
		} as const;
		const billing = {
			type: "parameterized",
			unit: "request",
			table: { a: { a: { a: { a: 1 } } } },
		};
		expect(() => formRate({ billing }, form)).toThrow(
			"Its price table would need more than three levels, which older builds reject.",
		);
	});

	test("each page-bound form names its page as page-reviews.json records it", () => {
		const bound = priceForms.filter(({ page }) => page);
		expect(bound.map(({ model }) => model).sort()).toEqual([
			"gpt-image-2.5-flare",
			"gpt-image-2.5-sunburst",
			"gpt-image-2.6-flare",
			"gpt-image-2.6-sunburst",
			"grok-imagine-video-1.5",
			"grok-imagine-video-1.5",
			"hailuo-2.3",
			"hailuo-2.3",
			"happy-horse",
			// Its reference and first-frame forms keep the same page.
			"happy-horse",
			"happy-horse",
			"kling-3.0-turbo/standard",
			"kling-3.0/standard",
			"kling-4.5-preview",
			"kling-4.5-preview",
			"kling-4.5-preview",
			"muse-video-2",
			"muse-video-2",
			"muse-video-2",
			"pixverse-v7",
			"pixverse-v7",
			"pixverse-v7",
			"veo3.1-fast-official",
			"veo3.1-fast-official",
			"veo3.1-fast-official",
			"veo3.1-quality-official",
			"veo3.1-quality-official",
			"veo3.1-quality-official",
			"wan2.5-text-to-video",
		]);
		for (const { page } of bound) {
			const review = pageReviews.pages.find(({ url }) => url === page?.url);
			expect({ url: review?.url, sha256: review?.sha256, accessed: review?.accessed }).toEqual({
				url: page?.url,
				sha256: page?.sha256,
				accessed: page?.accessed,
			});
		}
	});

	test("each of the 17 queued operations left unpriced reports its named disposition", async () => {
		expect(unknownForGood).toHaveLength(17);
		const gaps = await gapsOf(entriesOf(unknownForGood), unknownForGood);
		expect(gaps).toEqual(unknownForGood.map(namedGap));
	});

	test("the feed, basis and handoff with every form and the published rates fit their limits", async () => {
		const keys = [...derivedOperations, ...formOperations].filter(
			(pair, index, all) => all.findIndex((other) => keyOf(other) === keyOf(pair)) === index,
		);
		const { feed, basis } = await collect(entriesOf(keys), keys);
		const bytes = (value: unknown) => new TextEncoder().encode(`${JSON.stringify(value)}\n`).length;
		expect(bytes(feed)).toBeLessThan(65_536);
		expect(bytes(basis)).toBeLessThan(32_768);
		expect(bytes({ feed, basis })).toBeLessThan(122_880);
	});
});
