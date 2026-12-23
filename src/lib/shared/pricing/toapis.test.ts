import { expect, test } from "bun:test";
import bundled from "../../../../pricing/v1/toapis.json";
import { toapisFeed, toapisRates, toapisSnapshot } from "../../../../tests/fixtures/toapis-feed";
import { estimateDerivedPrice, type PricedRow } from "./derived-estimate";
import { estimatePrice, type PriceInput } from "./estimate";
import { estimateToapisImage, toapisPriceScope } from "./toapis-estimate";
import {
	decodeToapisPricingFeed,
	findToapisRate,
	toapisEffectiveObservations,
	toapisFeedExpiryMs,
	toapisRateExpiryMs,
} from "./toapis-feed";

const now = Date.parse("2026-11-21T12:00:00Z");
const day = 86_400_000;
test("standard Mini text-to-video uses exact token rates and always requires unknown-total consent", () => {
	const model = "seedance-2-mini";
	const input: PriceInput = {
		provider: "toapis",
		model,
		operation: "generate",
		options: { resolution: "480p" },
		sourceCount: 0,
		count: 1,
		retryLimit: 0,
	};
	const models = {
		...toapisSnapshot.models,
		[model]: { ...toapisSnapshot.models["seedance-2-5"], source: model },
	};
	const rates = [
		...toapisSnapshot.rates,
		...["480p", "720p"].flatMap((resolution) => [
			{ model, tier: { resolution, has_video_input: "false" }, usd: "1.88806" },
			{ model, tier: { resolution, has_video_input: "true" }, usd: "1.149254" },
		]),
	];
	const feed = toapisFeed({ ...toapisSnapshot, models, rates });
	for (const resolution of ["480p", "720p"]) {
		const freshInstall = estimatePrice(
			bundled,
			{ ...input, options: { resolution } },
			Date.parse(bundled.observedAt) + 1000,
		);
		expect(freshInstall).toMatchObject({
			reason: "token-usage-unknown",
			advertisedUnitRate: { usd: "1.88806" },
		});
		const quote = estimatePrice(feed, { ...input, options: { resolution } }, now);
		expect(quote).toMatchObject({
			status: "unknown",
			reason: "token-usage-unknown",
			maxAttempts: 1,
			advertisedUnitRate: {
				unit: "million-total-tokens",
				usd: "1.88806",
				approximateCredits: "377.612",
				source: { url: "https://toapis.com/model-guide/seedance-2-mini" },
			},
		});
	}
	expect(estimatePrice(undefined, input, now)).toMatchObject({ reason: "missing-feed" });
	expect(estimatePrice(toapisRates, input, now)).toMatchObject({ reason: "rate-unavailable" });
	const decoded = decodeToapisPricingFeed(feed);
	if (!decoded) throw new Error("Invalid Mini pricing fixture.");
	expect(estimatePrice(feed, input, toapisRateExpiryMs(decoded, model))).toMatchObject({
		reason: "expired-feed",
	});
	const imageRate = toapisFeed({
		...toapisSnapshot,
		models: {
			...models,
			[model]: { ...models[model], unit: "request", references: { covered: 0 } },
		},
		rates,
	});
	expect(estimatePrice(imageRate, input, now)).toMatchObject({ reason: "rate-unavailable" });
	expect(estimatePrice(feed, { ...input, model: "seedance-2-mini-global" }, now)).toMatchObject({
		reason: "unsupported-model",
	});
	expect(estimatePrice(feed, { ...input, options: { resolution: "1080p" } }, now)).toMatchObject({
		reason: "unsupported-input",
	});
});

const first = { role: "first_frame", url: "https://frames.example.com/one" };
const last = { role: "last_frame", url: "https://frames.example.com/two" };
const referenceImage = { role: "reference_image", url: "https://images.example.com/guide.png" };
const audio = { role: "reference_audio", url: "http://audio.example.net/guide.wav" };
const video = { role: "reference_video", url: "https://video.example/clip.mp4" };

test.each([
	["text-to-video", {}],
	["first-frame-to-video", { image_with_roles: [first] }],
	["first-and-last-frame-to-video", { image_with_roles: [first, last] }],
	["image-reference-to-video", { image_with_roles: [referenceImage] }],
	["video-reference-to-video", { video_with_roles: [video] }],
	[
		"multimodal-reference-to-video",
		{ image_with_roles: [referenceImage], audio_with_roles: [audio] },
	],
] as const)("Mini %s keeps its rate and expiry with seed and watermark", (operation, media) => {
	const model = "seedance-2-mini";
	const row: PricedRow = {
		key: {
			provider: "toapis",
			model,
			route: "POST /v1/videos/generations",
			operation,
		},
		rateKey: model,
		basis: "fixture-basis",
		price: undefined,
		fields: [],
	};
	const feed = decodeToapisPricingFeed(
		toapisFeed({
			...toapisSnapshot,
			models: {
				...toapisSnapshot.models,
				[model]: { ...toapisSnapshot.models["seedance-2-5"], source: model },
			},
			rates: [
				...toapisSnapshot.rates,
				{ model, tier: { resolution: "480p", has_video_input: "false" }, usd: "1.25" },
				{ model, tier: { resolution: "720p", has_video_input: "false" }, usd: "1.75" },
				{ model, tier: { resolution: "480p", has_video_input: "true" }, usd: "2.25" },
				{ model, tier: { resolution: "720p", has_video_input: "true" }, usd: "2.5" },
			],
		}),
	);
	if (!feed) throw new Error("Invalid Mini pricing fixture.");
	const expiry = toapisRateExpiryMs(feed, model);
	for (const [resolution, noVideo, withVideo] of [
		["480p", "1.25", "2.25"],
		["720p", "1.75", "2.5"],
	]) {
		const usd = operation === "video-reference-to-video" ? withVideo : noVideo;
		const body = { model, resolution, prompt: "A copper compass", duration: 12, ...media };
		for (const options of [
			{},
			{ seed: -1 },
			{ watermark: false },
			{ seed: 0, watermark: false },
			{ seed: 4294967295, watermark: true },
		]) {
			expect(
				estimateDerivedPrice({ toapis: feed }, row, { ...body, ...options }, expiry - 1),
			).toMatchObject({
				status: "unknown",
				reason: "token-usage-unknown",
				maxAttempts: 1,
				advertisedUnitRate: {
					unit: "million-total-tokens",
					usd,
					sourceDate: feed.observedAt,
					source: {
						url: "https://toapis.com/model-guide/seedance-2-mini",
						scope: "public-advertised",
						region: "global-site",
					},
					expiresAt: new Date(expiry).toISOString(),
				},
			});
		}
		const scalars = { ...body, seed: 0, watermark: false };
		expect(estimateDerivedPrice({ toapis: feed }, row, scalars, expiry)).toEqual({
			status: "unknown",
			reason: "expired-feed",
			maxAttempts: 1,
		});
		expect(estimateDerivedPrice({}, row, scalars, expiry - 1)).toEqual({
			status: "unknown",
			reason: "missing-feed",
			maxAttempts: 1,
		});
	}
});

test("Seedance scalar pricing requires typed values and supported media combinations", () => {
	const model = "seedance-2-mini";
	const input: PriceInput = {
		provider: "toapis",
		model,
		operation: "generate",
		sourceCount: 0,
		sourceKinds: [],
		options: { resolution: "720p", seed: 0, watermark: false },
		count: 1,
		retryLimit: 0,
	};
	const time = Date.parse(bundled.observedAt) + 1000;
	const unsupported = { status: "unknown", reason: "unsupported-input", maxAttempts: 1 } as const;
	for (const overrides of [
		{ resolution: "1080p" },
		{ seed: -2 },
		{ seed: 4294967296 },
		{ seed: 1.5 },
		{ seed: "0" },
		{ seed: "" },
		{ seed: null },
		{ watermark: "false" },
		{ watermark: 0 },
		{ watermark: "" },
		{ watermark: null },
		{ tools: [{ type: "web_search" }] },
	]) {
		const options = { ...input.options, ...overrides };
		for (const model of ["seedance-2-mini", "seedance-2-5"])
			expect(estimatePrice(bundled, { ...input, model, options }, time)).toEqual(unsupported);
	}
	for (const media of [
		{ operation: "animate", sourceCount: 1, sourceKinds: ["video"] },
		{ operation: "interpolate", sourceCount: 1, sourceKinds: ["image"] },
		{ operation: "edit", sourceCount: 1, sourceKinds: ["video"] },
		{ sourceCount: 2, sourceKinds: ["image", "video"] },
		{ sourceCount: 2, sourceKinds: ["audio", "image"] },
	] as const) {
		expect(estimatePrice(bundled, { ...input, ...media }, time)).toEqual(unsupported);
	}
	expect(estimatePrice(bundled, { ...input, model: "seedance-2-mini-global" }, time)).toMatchObject(
		{
			reason: "unsupported-model",
		},
	);
	expect(estimatePrice(bundled, input, time)).toMatchObject({
		status: "unknown",
		reason: "token-usage-unknown",
		advertisedUnitRate: { usd: "1.88806" },
	});
});

test("Mini frame quotes use the no-video rate only for their exact image roles", () => {
	const model = "seedance-2-mini";
	const row: PricedRow = {
		key: { provider: "toapis", model, route: "POST /v1/videos/generations" },
		rateKey: model,
		basis: "fixture-basis",
		price: undefined,
		fields: [],
	};
	const feed = { toapis: decodeToapisPricingFeed(bundled) };
	const time = Date.parse(bundled.observedAt) + 1000;
	for (const [operation, frames] of [
		["first-frame-to-video", [first]],
		["first-and-last-frame-to-video", [first, last]],
	] as const) {
		const priced = { ...row, key: { ...row.key, operation } };
		for (const resolution of ["480p", "720p"]) {
			const body = { model, resolution, prompt: "Animate", image_with_roles: frames };
			expect(estimateDerivedPrice(feed, priced, body, time)).toMatchObject({
				status: "unknown",
				reason: "token-usage-unknown",
				advertisedUnitRate: { usd: "1.88806" },
			});
			for (const invalid of [[], [last], [last, first], [first, first]]) {
				expect(
					estimateDerivedPrice(feed, priced, { ...body, image_with_roles: invalid }, time),
				).toMatchObject({ reason: "unsupported-input" });
			}
			expect(
				estimateDerivedPrice(feed, priced, { ...body, video_with_roles: [last] }, time),
			).toMatchObject({ reason: "unsupported-input" });
		}
	}
});

test("Mini video-reference quotes the fresh video-input rate and leaves total unknown", () => {
	const model = "seedance-2-mini";
	const row: PricedRow = {
		key: {
			provider: "toapis",
			model,
			route: "POST /v1/videos/generations",
			operation: "video-reference-to-video",
		},
		rateKey: model,
		basis: "fixture-basis",
		price: undefined,
		fields: [],
	};
	const feed = {
		toapis: decodeToapisPricingFeed(
			toapisFeed({
				...toapisSnapshot,
				models: {
					...toapisSnapshot.models,
					[model]: { ...toapisSnapshot.models["seedance-2-5"], source: model },
				},
				rates: [
					...toapisSnapshot.rates,
					{ model, tier: { resolution: "480p", has_video_input: "true" }, usd: "2.71828" },
					{ model, tier: { resolution: "720p", has_video_input: "true" }, usd: "3.14159" },
				],
			}),
		),
	};
	if (!feed.toapis) throw new Error("Invalid Mini pricing fixture.");
	const { observedAt } = feed.toapis;
	const expiresAt = new Date(toapisRateExpiryMs(feed.toapis, model)).toISOString();
	const image = referenceImage;
	const unsupported = { status: "unknown", reason: "unsupported-input", maxAttempts: 1 } as const;
	for (const [resolution, usd] of [
		["480p", "2.71828"],
		["720p", "3.14159"],
	]) {
		const body = { model, resolution };
		const estimate = (video_with_roles: unknown) =>
			estimateDerivedPrice(feed, row, { ...body, video_with_roles }, now);
		for (const count of [1, 2, 3]) {
			expect(estimate(Array.from({ length: count }, () => video))).toMatchObject({
				status: "unknown",
				reason: "token-usage-unknown",
				advertisedUnitRate: {
					usd,
					unit: "million-total-tokens",
					sourceDate: observedAt,
					source: { url: "https://toapis.com/model-guide/seedance-2-mini" },
					expiresAt,
				},
			});
		}
		for (const slots of [
			[],
			[video, video, video, video],
			[video, image],
			[{ ...video, seed: 0 }],
			Array(2),
		]) {
			expect(estimate(slots)).toEqual(unsupported);
		}
		expect(
			estimateDerivedPrice(
				feed,
				row,
				{ ...body, video_with_roles: [video], image_with_roles: [image] },
				now,
			),
		).toEqual(unsupported);
	}
	const input = {
		provider: "toapis",
		model,
		operation: "generate",
		options: { resolution: "720p" },
		count: 1,
		retryLimit: 0,
	} as const;
	for (const sourceKinds of [
		["video", "video", "video", "video"],
		["video", "image"],
		["video", "audio"],
	] as const) {
		expect(
			estimatePrice(feed, { ...input, sourceCount: sourceKinds.length, sourceKinds }, now),
		).toEqual(unsupported);
	}
});

test("Mini quotes the no-video rate for one to nine images followed by one to three audio clips", () => {
	const model = "seedance-2-mini";
	const row: PricedRow = {
		key: {
			provider: "toapis",
			model,
			route: "POST /v1/videos/generations",
			operation: "multimodal-reference-to-video",
		},
		rateKey: model,
		basis: "fixture-basis",
		price: undefined,
		fields: [],
	};
	const raw = toapisFeed({
		...toapisSnapshot,
		models: {
			...toapisSnapshot.models,
			[model]: { ...toapisSnapshot.models["seedance-2-5"], source: model },
		},
		rates: [
			...toapisSnapshot.rates,
			{ model, tier: { resolution: "480p", has_video_input: "false" }, usd: "1.23456" },
			{ model, tier: { resolution: "720p", has_video_input: "false" }, usd: "1.88806" },
			{ model, tier: { resolution: "720p", has_video_input: "true" }, usd: "3.14159" },
		],
	});
	const feed = { toapis: decodeToapisPricingFeed(raw) };
	if (!feed.toapis) throw new Error("Invalid Mini pricing fixture.");
	const image = referenceImage;
	const body = { model, resolution: "720p", aspect_ratio: "16:9", generate_audio: true };
	const unsupported = { status: "unknown", reason: "unsupported-input", maxAttempts: 1 } as const;
	for (let count = 1; count <= 9; count++) {
		for (const [audioCount, resolution, usd, generate_audio] of [
			[1, "720p", "1.88806", true],
			[2, "480p", "1.23456", false],
			[3, "720p", "1.88806", true],
		] as const) {
			const quote = estimateDerivedPrice(
				feed,
				row,
				{
					...body,
					resolution,
					generate_audio,
					image_with_roles: Array(count).fill(image),
					audio_with_roles: Array(audioCount).fill(audio),
				},
				now,
			);
			expect(quote).toMatchObject({
				status: "unknown",
				reason: "token-usage-unknown",
				advertisedUnitRate: {
					usd,
					unit: "million-total-tokens",
					expiresAt: new Date(toapisRateExpiryMs(feed.toapis, model)).toISOString(),
				},
			});
		}
	}
	for (const media of [
		{ audio_with_roles: [audio] },
		{ image_with_roles: [image] },
		{ image_with_roles: [image], audio_with_roles: [] },
		{ image_with_roles: [image], audio_with_roles: Array(4).fill(audio) },
		{ image_with_roles: [], audio_with_roles: [audio] },
		{ image_with_roles: Array(10).fill(image), audio_with_roles: [audio] },
		{ image_with_roles: [image, audio], audio_with_roles: [audio] },
		{
			image_with_roles: [image, { ...image, url: "http://images.example.com/2" }],
			audio_with_roles: [audio],
		},
		{ image_with_roles: [image], audio_with_roles: [audio, { ...audio, url: image.url }] },
		{ image_with_roles: [image], audio_with_roles: [audio], video_with_roles: [video] },
		{ image_with_roles: [audio], audio_with_roles: [image] },
	])
		expect(estimateDerivedPrice(feed, row, { ...body, ...media }, now)).toEqual(unsupported);
	// Audio on any other Mini key has no rate.
	for (const operation of [
		"text-to-video",
		"image-reference-to-video",
		"video-reference-to-video",
	] as const)
		expect(
			estimateDerivedPrice(
				feed,
				{ ...row, key: { ...row.key, operation } },
				{ ...body, image_with_roles: [image], audio_with_roles: [audio] },
				now,
			),
		).toEqual(unsupported);
	const input = {
		provider: "toapis",
		model,
		operation: "generate",
		options: { resolution: "720p" },
		count: 1,
		retryLimit: 0,
	} as const;
	expect(
		estimatePrice(raw, { ...input, sourceCount: 2, sourceKinds: ["image", "audio"] }, now),
	).toMatchObject({ advertisedUnitRate: { usd: "1.88806" } });
	for (const sourceKinds of [
		["audio"],
		["image", "audio", "audio", "audio", "audio"],
		["image", "audio", "image", "audio"],
		["audio", "image"],
		[...Array(10).fill("image"), "audio"],
		["image", "audio", "video"],
	] as const)
		expect(
			estimatePrice(raw, { ...input, sourceCount: sourceKinds.length, sourceKinds }, now),
		).toEqual(unsupported);
});

const image: PriceInput = {
	provider: "toapis",
	model: "doubao-seedream-5-5",
	operation: "generate",
	options: {
		disable_nsfw: false,
		size: "2K",
		metadata: { background: "auto", output_format: "png", watermark: false },
	},
	sourceCount: 0,
	count: 5,
	retryLimit: 3,
};
const feedWith = (change: Partial<typeof toapisSnapshot>) =>
	toapisFeed({ ...toapisSnapshot, ...change });
const withModel = (model: string, change: Record<string, unknown>) =>
	feedWith({
		models: {
			...toapisSnapshot.models,
			[model]: { ...toapisSnapshot.models[model as keyof typeof toapisSnapshot.models], ...change },
		} as typeof toapisSnapshot.models,
	});

test("quotes the public rate for a tier and initial batch in approximate ToAPIs credits and USD", () => {
	const feed = decodeToapisPricingFeed(toapisRates);
	expect(feed).toBeDefined();
	expect(estimatePrice(feed, image, now)).toMatchObject({
		status: "known",
		unit: "toapis_credit",
		perRequest: "5.6",
		batch: "28",
		usd: { perRequest: "0.028", batch: "0.14" },
		maxAttempts: 20,
		sourceDate: toapisRates.observedAt,
		source: {
			url: "https://toapis.com/model-guide/doubao-seedream-5-5",
			scope: "public-advertised",
			region: "global-site",
			publishedAt: null,
		},
		conversionSourceUrl: "https://toapis.com/pricing",
	});
	expect(
		estimatePrice(
			feed,
			{ ...image, operation: "edit", sourceCount: 10, options: { size: "1.5K" } },
			now,
		),
	).toMatchObject({
		status: "known",
		perRequest: "16",
		batch: "80",
		usd: { perRequest: "0.08", batch: "0.4" },
		referenceImages: { count: 10, usdEach: "0.0064", approximateCreditsEach: "1.28" },
	});
});

test.each([
	["2K", 0, "5.6", "0.028"],
	["2K", 1, "6.88", "0.0344"],
	["2K", 2, "8.16", "0.0408"],
	["2K", 10, "18.4", "0.092"],
	// A billed 1K edit with one reference settled at 4.48 credits ($0.0224), input_images: 1.
	["1K", 1, "4.48", "0.0224"],
] as const)(
	"quotes a %s request with %i references as the tier plus each reference",
	(size, references, credits, usd) => {
		const input = {
			...image,
			count: 1,
			operation: references ? "edit" : "generate",
			sourceCount: references,
			options: { ...image.options, size },
		};
		const quote = estimatePrice(decodeToapisPricingFeed(toapisRates), input, now);
		expect(quote).toMatchObject({
			status: "known",
			perRequest: credits,
			batch: credits,
			usd: { perRequest: usd, batch: usd },
		});
		if (references) {
			expect(quote).toMatchObject({
				referenceImages: { count: references, usdEach: "0.0064", approximateCreditsEach: "1.28" },
			});
		} else {
			expect(quote).not.toHaveProperty("referenceImages");
		}
	},
);

test("an edit expires with the older of its model page and the conversion page", () => {
	const feed = decodeToapisPricingFeed(withModel("doubao-seedream-5-5", { cacheAgeSeconds: 120 }));
	const edit = { ...image, operation: "edit", sourceCount: 2 };
	const expiry = Date.parse(toapisRates.observedAt) + 30 * day - 120_000;
	expect(estimatePrice(feed, edit, expiry - 1)).toMatchObject({
		status: "known",
		expiresAt: new Date(expiry).toISOString(),
	});
	expect(estimatePrice(feed, edit, expiry)).toMatchObject({
		status: "unknown",
		reason: "expired-feed",
	});
});

test.each([
	{},
	{ size: "2048x2048" },
	{ size: "2K", n: 2 },
	{ size: "2K", metadata: { layer_decomposition: true } },
	{ size: "2K", metadata: { background: "transparent", output_format: "jpeg" } },
	{ size: "2K", metadata: { watermark: true } },
	{ size: "2K", resolution: "1K" },
	{ size: "2K", unknown: true },
	{ size: "2K", optimize_prompt_options: { mode: "fast" } },
	{ size: "2K", optimize_prompt_options: { mode: "standard", extra: true } },
])("keeps an uncovered image request unknown %#", (options) => {
	expect(estimatePrice(decodeToapisPricingFeed(toapisRates), { ...image, options }, now)).toEqual({
		status: "unknown",
		reason: "unsupported-input",
		maxAttempts: 20,
	});
});

const seedance = (
	resolution: unknown,
	sourceKinds: NonNullable<PriceInput["sourceKinds"]> = [],
): PriceInput => ({
	...image,
	model: "seedance-2-5",
	options: resolution === undefined ? {} : { resolution },
	sourceKinds,
	sourceCount: sourceKinds.length,
});

test.each([
	["generate", [], -1, false],
	["animate", ["image"], 0, true],
	["interpolate", ["image", "image"], 0xffffffff, false],
] as const)(
	"Seedance 2.5 %s keeps the no-video rate with seed and watermark",
	(operation, kinds, seed, watermark) => {
		const feed = feedWith({
			rates: toapisSnapshot.rates.map((rate) =>
				rate.tier.has_video_input === "false" && rate.tier.resolution === "480p"
					? { ...rate, usd: "8" }
					: rate,
			),
		});
		for (const [resolution, usd] of [
			["480p", "8"],
			["720p", "10"],
		]) {
			const input = { ...seedance(resolution, kinds), operation };
			for (const settings of [{ seed }, { watermark }, { seed, watermark }]) {
				const options = { resolution, video_operation: "generate", ...settings };
				expect(estimatePrice(feed, { ...input, options }, now)).toMatchObject({
					status: "unknown",
					reason: "token-usage-unknown",
					advertisedUnitRate: { unit: "million-total-tokens", usd },
				});
			}
		}
	},
);

test.each([
	["generate", ["image"]],
	["generate", ["video"]],
	["animate", ["image", "image"]],
	["interpolate", ["image"]],
	["interpolate", ["image", "video"]],
	["edit", ["video"]],
] as const)("Seedance 2.5 refuses scalar pricing for %s with %j", (operation, kinds) => {
	const input = { ...seedance("720p", kinds), operation };
	for (const settings of [{ seed: 0 }, { watermark: true }]) {
		const options = { ...input.options, ...settings };
		expect(estimatePrice(toapisRates, { ...input, options }, now)).toEqual({
			status: "unknown",
			reason: "unsupported-input",
			maxAttempts: 20,
		});
	}
});

test.each([
	["generate", [], "10"],
	["generate", ["image"], "10"],
	["animate", ["image"], "10"],
	["interpolate", ["image", "image"], "10"],
	["generate", ["image", "audio"], "10"],
	["generate", ["image", "video", "audio"], "6"],
	["edit", ["video"], "6"],
	["generate", ["video", "unknown"], "6"],
] as const)("uses the actual input media for Seedance %s %j", (operation, sourceKinds, usd) => {
	expect(
		estimatePrice(toapisRates, { ...seedance("720p", sourceKinds), operation }, now),
	).toMatchObject({
		status: "unknown",
		reason: "token-usage-unknown",
		advertisedUnitRate: {
			unit: "million-total-tokens",
			usd,
			source: { url: "https://toapis.com/model-guide/seedance-2-5" },
		},
	});
});

test.each([
	["480p", [], "10"],
	["1080p", [], "11"],
	["1080p", ["video"], "6.571429"],
	// The guide writes 4k; a request may send either case.
	["4k", [], "4.7"],
	["4K", ["video"], "2.9"],
] as const)("matches Seedance's advertised rate at %s with inputs %j", (resolution, kinds, usd) => {
	expect(estimatePrice(toapisRates, seedance(resolution, kinds), now)).toMatchObject({
		status: "unknown",
		reason: "token-usage-unknown",
		advertisedUnitRate: { usd },
	});
});

test.each([["1440p"], [undefined], [["720p"]]])(
	"never states another resolution's Seedance rate for %j",
	(resolution) => {
		expect(estimatePrice(toapisRates, seedance(resolution), now)).toEqual({
			status: "unknown",
			reason: "rate-unavailable",
			maxAttempts: 20,
		});
	},
);

test.each([
	{ operation: "edit", sourceCount: 1 },
	{ operation: "generate", sourceCount: 1, sourceKinds: ["unknown"] },
	{ operation: "edit", sourceCount: 1, sourceKinds: ["image"] },
	{ operation: "generate", sourceCount: 2, sourceKinds: ["video"] },
] as const)("leaves the unit rate unknown for ambiguous or invalid Seedance media %#", (media) => {
	const input = { ...image, model: "seedance-2-5", options: { resolution: "720p" }, ...media };
	expect(estimatePrice(toapisRates, input, now)).toEqual({
		status: "unknown",
		reason: "unsupported-input",
		maxAttempts: 20,
	});
});

test("uses the older model or conversion evidence for expiry", () => {
	const feed = decodeToapisPricingFeed(
		feedWith({ conversion: { cacheAgeSeconds: 60, receiptDelaySeconds: 0 } }),
	);
	const expiry = Date.parse(toapisRates.observedAt) + 30 * day - 60_000;
	expect(estimatePrice(feed, image, expiry - 1)).toMatchObject({ status: "known" });
	expect(estimatePrice(feed, image, expiry)).toMatchObject({
		status: "unknown",
		reason: "expired-feed",
	});
	expect(estimatePrice(feed, image, Date.parse(toapisRates.observedAt) - 1)).toMatchObject({
		reason: "invalid-clock",
	});
});

test("covers the advertised 2K transparent PNG example", () => {
	const feed = decodeToapisPricingFeed(toapisRates);
	const options = { size: "2K", metadata: { background: "transparent", output_format: "png" } };
	expect(estimatePrice(feed, { ...image, options }, now)).toMatchObject({
		status: "known",
		perRequest: "5.6",
	});
});

test("keys each page's observation by model, and ages each rate with its own page", () => {
	const feed = decodeToapisPricingFeed(
		feedWith({
			conversion: { cacheAgeSeconds: null, receiptDelaySeconds: 4 },
			models: {
				"doubao-seedream-5-5": {
					...toapisSnapshot.models["doubao-seedream-5-5"],
					cacheAgeSeconds: 9,
					receiptDelaySeconds: 2,
				},
				"seedance-2-5": toapisSnapshot.models["seedance-2-5"],
			},
		}),
	);
	if (!feed) throw new Error("Valid staggered feed was rejected.");
	const observed = Date.parse(feed.observedAt);
	const seconds = Object.fromEntries(
		Object.entries(toapisEffectiveObservations(feed)).map(([page, time]) => [
			page,
			(observed - time) / 1000,
		]),
	);
	expect(seconds).toEqual({
		"https://toapis.com/pricing": 4,
		"doubao-seedream-5-5": 11,
		"seedance-2-5": 0,
	});
	const expiry = observed + 30 * day;
	expect(toapisRateExpiryMs(feed, "doubao-seedream-5-5")).toBe(expiry - 11_000);
	expect(toapisRateExpiryMs(feed, "seedance-2-5")).toBe(expiry - 4000);
	expect(toapisFeedExpiryMs(feed)).toBe(expiry - 11_000);
});

test("finds a rate by its exact parameters, matching values without regard to case", () => {
	const feed = decodeToapisPricingFeed(toapisRates);
	if (!feed) throw new Error("The fixture did not decode.");
	expect(
		findToapisRate(feed, "seedance-2-5", { has_video_input: "true", resolution: "4K" }),
	).toEqual({
		model: "seedance-2-5",
		tier: { has_video_input: "true", resolution: "4k" },
		usd: "2.9",
		approximateCredits: "580",
	});
	expect(findToapisRate(feed, "seedance-2-5", { resolution: "4k" })).toBeUndefined();
	expect(findToapisRate(feed, "doubao-seedream-4-0", {})).toBeUndefined();
});

test("decodes the published form unchanged", () => {
	expect<unknown>(decodeToapisPricingFeed(toapisRates)).toEqual(toapisRates);
});

// The format published before 2026-12-04, which a build now treats as absent.
const earlierFormat = {
	version: 2,
	provider: "toapis",
	observedAt: "2026-11-30T05:40:12Z",
	creditsPerUsd: "200",
	conversionSourceUrl: "https://toapis.com/pricing",
	conversionCacheAgeSeconds: null,
	receiptDelaySeconds: { conversion: 1, image: 0, video: 0 },
	rates: [],
	gaps: [],
};

const [firstRow, ...otherRows] = toapisRates.rows;
test.each([
	["the earlier published format", earlierFormat],
	["a version field", { ...toapisRates, version: 1 }],
	["another provider", { ...toapisRates, provider: "poyo" }],
	["another conversion", { ...toapisRates, creditsPerUsd: "100" }],
	["a fractional observation", { ...toapisRates, observedAt: "2026-11-20T12:00:00.125Z" }],
	["an offset observation", { ...toapisRates, observedAt: "2026-11-20T12:00:00+00:00" }],
	[
		"a shipped model missing",
		toapisFeed({
			...toapisSnapshot,
			models: { "seedance-2-5": toapisSnapshot.models["seedance-2-5"] },
			rates: toapisSnapshot.rates.filter((rate) => rate.model === "seedance-2-5"),
		}),
	],
	[
		"a model without rates",
		withModel("doubao-seedream-4-0", {
			...toapisSnapshot.models["doubao-seedream-5-5"],
			source: "doubao-seedream-4-0",
		}),
	],
	["a row naming no model", { ...toapisRates, rows: [{ ...firstRow, model: 9 }, ...otherRows] }],
	["a row naming no tier", { ...toapisRates, rows: [{ ...firstRow, tier: 99 }, ...otherRows] }],
	["a zero rate", { ...toapisRates, rows: [{ ...firstRow, usd: "0" }, ...otherRows] }],
	[
		"a rate beyond six places",
		{ ...toapisRates, rows: [{ ...firstRow, usd: "0.0160001" }, ...otherRows] },
	],
	[
		"a row with another field",
		{ ...toapisRates, rows: [{ ...firstRow, unit: "image" }, ...otherRows] },
	],
	[
		"one tier twice",
		{ ...toapisRates, rows: [firstRow, ...otherRows, { ...firstRow, usd: "0.02" }] },
	],
	[
		"one tier twice by case",
		feedWith({
			rates: [
				...toapisSnapshot.rates,
				{ model: "doubao-seedream-5-5", tier: { resolution: "1k" }, usd: "0.02" },
			],
		}),
	],
	[
		"tiers with other parameters",
		feedWith({
			rates: [
				...toapisSnapshot.rates,
				{ model: "doubao-seedream-5-5", tier: { quality: "low" }, usd: "0.02" },
			],
		}),
	],
	["a gap for a priced model", feedWith({ gaps: { "seedance-2-5": "changed" } })],
	["a gap with another reason", feedWith({ gaps: { "flux-2-pro": "skipped" } })],
	["references on a token rate", withModel("seedance-2-5", { references: { covered: 0 } })],
	[
		"an image model without its references",
		withModel("doubao-seedream-5-5", { references: undefined }),
	],
	[
		"a free allowance beyond any page",
		withModel("doubao-seedream-5-5", { references: { covered: 17 } }),
	],
	[
		"a zero reference charge",
		withModel("doubao-seedream-5-5", { references: { covered: 0, usdEach: "0" } }),
	],
	["another unit", withModel("doubao-seedream-5-5", { unit: "image" })],
	[
		"a source URL instead of a slug",
		withModel("doubao-seedream-5-5", {
			source: "https://toapis.com/model-guide/doubao-seedream-5-5",
		}),
	],
	[
		"a page older than the epoch",
		withModel("seedance-2-5", { cacheAgeSeconds: Number.MAX_SAFE_INTEGER }),
	],
	[
		"a negative receipt delay",
		feedWith({ conversion: { cacheAgeSeconds: null, receiptDelaySeconds: -1 } }),
	],
] as const)("rejects %s", (_reason, feed) => {
	expect(decodeToapisPricingFeed(feed)).toBeUndefined();
});

// Derived ToAPIs image rows (B1-C's C7) quote through this per-model lookup.
const page = { cacheAgeSeconds: null, receiptDelaySeconds: 0 };
const imageModel = (source: string, references: { covered: number; usdEach?: string }) => ({
	source,
	unit: "request",
	...page,
	references,
});
const guides = decodeToapisPricingFeed(
	toapisFeed({
		...toapisSnapshot,
		models: {
			...toapisSnapshot.models,
			"kling-image-4.0": {
				...imageModel("kling-image-4-0", { covered: 0, usdEach: "0.003" }),
				receiptDelaySeconds: 60,
			},
			"gpt-image-2.5-flare": imageModel("gpt-image-2-5", { covered: 1 }),
			"doubao-seedream-4-0": imageModel("doubao-seedream-4-0", { covered: 0 }),
			"doubao-seedream-5-0-pro": imageModel("doubao-seedream-5-0-pro", { covered: 1 }),
			"gemini-3-pro-image-preview": imageModel("gemini-3-pro-image-preview", { covered: 0 }),
			"qwen-image-3.0": imageModel("qwen-image-3-0", { covered: 0, usdEach: "0.0021" }),
		},
		gaps: { "flux-2-pro": "changed" },
		rates: [
			...toapisSnapshot.rates,
			{ model: "kling-image-4.0", tier: { resolution: "2K" }, usd: "0.063" },
			{ model: "kling-image-4.0", tier: { resolution: "8K" }, usd: "0.157" },
			{ model: "gpt-image-2.5-flare", tier: { resolution: "1K" }, usd: "0.0225" },
			{ model: "doubao-seedream-4-0", tier: {}, usd: "0.0285" },
			{ model: "doubao-seedream-5-0-pro", tier: { resolution: "1k" }, usd: "0.042857" },
			{ model: "gemini-3-pro-image-preview", tier: { resolution: "2K" }, usd: "0.05" },
			{ model: "qwen-image-3.0", tier: { resolution: "1K" }, usd: "0.021" },
		],
	}),
);
const quoteImage = (request: Parameters<typeof estimateToapisImage>[1], at = now) =>
	estimateToapisImage(guides, request, at);

test.each([
	["a stated charge per reference", "kling-image-4.0", { resolution: "2K" }, 3, "0.072", "14.4"],
	[
		"no references on a rate covering one",
		"gpt-image-2.5-flare",
		{ resolution: "1K" },
		0,
		"0.0225",
		"4.5",
	],
	[
		"the one reference a rate covers",
		"gpt-image-2.5-flare",
		{ resolution: "1K" },
		1,
		"0.0225",
		"4.5",
	],
	["a Default rate without references", "doubao-seedream-4-0", {}, 0, "0.0285", "5.7"],
	[
		"an unrounded rate in another case",
		"doubao-seedream-5-0-pro",
		{ resolution: "1K" },
		1,
		"0.042857",
		"8.5714",
	],
] as const)("quotes %s", (_reason, model, tier, references, usd, credits) => {
	expect(quoteImage({ model, tier, references })).toMatchObject({
		status: "known",
		unit: "toapis_credit",
		perRequest: credits,
		usd: { perRequest: usd },
		source: { url: expect.stringContaining("https://toapis.com/model-guide/") },
	});
});

test("states the charge per reference beyond those the rate covers", () => {
	expect(
		quoteImage({ model: "kling-image-4.0", tier: { resolution: "2K" }, references: 3 }),
	).toMatchObject({
		referenceImages: { count: 3, usdEach: "0.003", approximateCreditsEach: "0.6" },
	});
	expect(
		quoteImage({ model: "gpt-image-2.5-flare", tier: { resolution: "1K" }, references: 1 }),
	).not.toHaveProperty("referenceImages");
});

test.each([
	// The rate is keyed by one reference and no source prices a second (R1.9).
	["a second reference on a rate covering one", "gpt-image-2.5-flare", { resolution: "1K" }, 2],
	["references where none is priced", "doubao-seedream-4-0", {}, 1],
	["a second reference on Seedream 5.0 Pro", "doubao-seedream-5-0-pro", { resolution: "1k" }, 2],
	["a tier the page does not price", "kling-image-4.0", { resolution: "4K" }, 0],
	["another parameter", "kling-image-4.0", { resolution: "2K", quality: "high" }, 0],
	["a model whose guide is a gap", "flux-2-pro", { resolution: "1K" }, 0],
	["a model the feed does not carry", "gpt-image-2", { resolution: "1K" }, 0],
	["a token-billed model", "seedance-2-5", { has_video_input: "false", resolution: "720p" }, 0],
] as const)("leaves %s unknown", (_reason, model, tier, references) => {
	expect(quoteImage({ model, tier, references })).toEqual({
		status: "unknown",
		reason: "rate-unavailable",
		maxAttempts: 1,
	});
});

test("leaves a request with grounding on, or an invalid reference count, unknown", () => {
	const request = {
		model: "gemini-3-pro-image-preview",
		tier: { resolution: "2K" },
		references: 0,
	};
	expect(quoteImage(request)).toMatchObject({ status: "known", perRequest: "10" });
	for (const invalid of [
		{ ...request, grounding: true },
		{ ...request, references: -1 },
		{ ...request, references: 1.5 },
	]) {
		expect(quoteImage(invalid)).toMatchObject({ status: "unknown", reason: "unsupported-input" });
	}
});

test("a derived quote ages with its own model page and checks the clock and feed", () => {
	const request = { model: "kling-image-4.0", tier: { resolution: "8K" }, references: 0 };
	const expiry = Date.parse(toapisSnapshot.observedAt) + 30 * day - 60_000;
	expect(quoteImage(request, expiry - 1)).toMatchObject({
		status: "known",
		expiresAt: new Date(expiry).toISOString(),
	});
	expect(quoteImage(request, expiry)).toMatchObject({ reason: "expired-feed" });
	expect(quoteImage(request, Date.parse(toapisSnapshot.observedAt) - 1)).toMatchObject({
		reason: "invalid-clock",
	});
	expect(estimateToapisImage(undefined, request, now)).toMatchObject({ reason: "missing-feed" });
});

test.each([0, -1, 1.5, Number.NaN])("a derived quote refuses a request count of %p", (count) => {
	const request = { model: "kling-image-4.0", tier: { resolution: "8K" }, references: 0 };
	expect(estimateToapisImage(guides, request, now, count)).toMatchObject({
		status: "unknown",
		reason: "unsupported-input",
	});
});

test("Review states the public, global-site scope and, where ToAPIs says so, the account region", () => {
	const global = "When available, estimates use ToAPIs’ advertised global-site rate.";
	const region =
		"ToAPIs says this rate depends on your account's pricing region, so yours may differ.";
	expect(toapisPriceScope("doubao-seedream-5-5")).toEqual([global]);
	for (const model of [
		"gemini-nano-banana-3",
		"kling-image-4.0",
		"qwen-image-3.0",
		"qwen-image-3.0-pro",
	])
		expect(toapisPriceScope(model)).toEqual([global, region]);
});

test("shipped Seedream 5.5 quotes its 3K tier", () => {
	const quote = estimatePrice(
		decodeToapisPricingFeed(toapisRates),
		{ ...image, count: 1, retryLimit: 0, options: { ...image.options, size: "3K" } },
		now,
	);
	expect(quote).toMatchObject({
		status: "known",
		perRequest: "12.64",
		usd: { perRequest: "0.0632" },
	});
	expect(
		estimatePrice(
			decodeToapisPricingFeed(toapisRates),
			{ ...image, operation: "edit", sourceCount: 2, options: { size: "3K" } },
			now,
		),
	).toMatchObject({ status: "known", perRequest: "15.2", referenceImages: { count: 2 } });
});

test("Seedream 5.5 prices a valid explicit size above 4,624,220 pixels at 3K", () => {
	const quote = estimatePrice(
		toapisRates,
		{
			...image,
			operation: "edit",
			sourceCount: 2,
			count: 1,
			options: { size: "3269x1415" },
		},
		now,
	);
	expect(quote).toMatchObject({
		status: "known",
		usd: { perRequest: "0.076" },
		referenceImages: { count: 2 },
	});
});

test.each([
	{ size: "3268x1415" },
	{ size: "2881x2880" },
	{ size: "16001x300" },
	{ size: "3269x1415", aspect_ratio: "16:9" },
	{ size: "3269x1415", resolution: "2K" },
])("Seedream 5.5 leaves an unpriced or invalid pixel size unknown %#", (options) => {
	expect(estimatePrice(toapisRates, { ...image, options }, now)).toMatchObject({
		status: "unknown",
		reason: "unsupported-input",
	});
});

const httpFirst = { ...first, url: "http://frames.example.com/start" };

// Standard and Fast share API documentation, but each has its own pricing guide.
const seedance2Guide = { ...page, source: "seedance-2", unit: "million-total-tokens" };
const seedance2Rows = [
	...toapisSnapshot.rates,
	...[
		["seedance-2", "480p", "3.1"],
		["seedance-2", "720p", "3.2"],
		["seedance-2-fast", "480p", "1.1"],
		["seedance-2-fast", "720p", "1.2"],
	].flatMap(([model, resolution, usd]) => [
		{ model, tier: { resolution, duration: "5s", has_video_input: "false" }, usd },
		{ model, tier: { resolution, duration: "5s", has_video_input: "true" }, usd: "9" },
	]),
];
const seedance2Models = {
	...toapisSnapshot.models,
	"seedance-2": seedance2Guide,
	"seedance-2-fast": { ...seedance2Guide, source: "seedance-2-fast", cacheAgeSeconds: 60 },
};
const seedance2Rates = feedWith({ models: seedance2Models, rates: seedance2Rows });

for (const [model, low, high] of [
	["seedance-2", "3.1", "3.2"],
	["seedance-2-fast", "1.1", "1.2"],
]) {
	const unknown = { status: "unknown", maxAttempts: 1 } as const;
	test.each([
		["first-frame-to-video", [first]],
		["first-and-last-frame-to-video", [first, last]],
	] as const)(
		`${model} %s quotes only its own fresh no-video tier for ordered HTTPS frames`,
		(operation, frames) => {
			const row: PricedRow = {
				key: { provider: "toapis", model, route: "POST /v1/videos/generations", operation },
				rateKey: model,
				basis: "fixture-basis",
				price: undefined,
				fields: [],
			};
			const toapis = decodeToapisPricingFeed(seedance2Rates);
			if (!toapis) throw new Error("Invalid Seedance 2 pricing fixture.");
			const expiry = toapisRateExpiryMs(toapis, model);
			const body = {
				model,
				prompt: "Animate",
				image_with_roles: frames,
				resolution: "720p",
				duration: 5,
				aspect_ratio: "16:9",
				generate_audio: true,
				return_last_frame: false,
				disable_nsfw: false,
			};
			for (const [resolution, usd, scalars] of [
				["480p", low, {}],
				["720p", high, { seed: 0, watermark: false }],
			] as const) {
				expect(
					estimateDerivedPrice({ toapis }, row, { ...body, resolution, ...scalars }, expiry - 1),
				).toMatchObject({
					...unknown,
					reason: "token-usage-unknown",
					advertisedUnitRate: {
						unit: "million-total-tokens",
						usd,
						source: { url: `https://toapis.com/model-guide/${model}` },
						expiresAt: new Date(expiry).toISOString(),
					},
				});
			}
			expect(estimateDerivedPrice({ toapis }, row, body, expiry)).toEqual({
				...unknown,
				reason: "expired-feed",
			});
			expect(estimateDerivedPrice({}, row, body, now)).toEqual({
				...unknown,
				reason: "missing-feed",
			});
			for (const change of [
				{ model: model === "seedance-2" ? "seedance-2-fast" : "seedance-2" },
				{ image_with_roles: frames.length === 1 ? [first, last] : [first] },
				{ image_with_roles: [httpFirst, ...frames.slice(1)] },
				...(frames.length === 1
					? [{ image_with_roles: [last] }]
					: [
							{ image_with_roles: [last, first] },
							{ image_with_roles: [first, { ...last, url: first.url }] },
							{ image_with_roles: [first, { ...last, url: httpFirst.url }] },
						]),
				{ image_with_roles: [referenceImage, ...frames.slice(1)] },
				{ image_urls: [first.url] },
				{ video_with_roles: [video] },
				{ audio_with_roles: [audio] },
				{ resolution: "720P" },
				{ resolution: "1080p" },
				{ seed: "0" },
				{ watermark: "false" },
			]) {
				expect(estimateDerivedPrice({ toapis }, row, { ...body, ...change }, now)).toEqual({
					...unknown,
					reason: "unsupported-input",
				});
			}
		},
	);

	test(`${model} prices only offered five-second text cells with no sources`, () => {
		const fresh = Date.parse(bundled.observedAt) + 1000;
		const quote = (
			resolution: string,
			aspect_ratio: string,
			duration = 5,
			sourceKinds: PriceInput["sourceKinds"] = [],
		) =>
			estimatePrice(
				bundled,
				{
					provider: "toapis",
					model,
					operation: "generate",
					sourceCount: sourceKinds.length,
					sourceKinds,
					count: 1,
					retryLimit: 0,
					options: { duration, resolution, aspect_ratio, generate_audio: true },
				},
				fresh,
			);
		for (const tier of ["480p", "720p", "1080p", "4k"])
			for (const ratio of ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "adaptive"]) {
				const rate =
					(ratio === "adaptive" && model === "seedance-2") || tier === "4k"
						? undefined
						: tier === "1080p"
							? model === "seedance-2" && ["16:9", "9:16", "1:1"].includes(ratio)
								? "7.285714"
								: undefined
							: model === "seedance-2"
								? "6.571429"
								: "4.141791";
				if (rate)
					expect(quote(tier, ratio)).toMatchObject({
						status: "unknown",
						reason: "token-usage-unknown",
						advertisedUnitRate: { usd: rate },
					});
				else expect(quote(tier, ratio)).not.toHaveProperty("advertisedUnitRate");
			}
		for (const invalid of [
			quote("720p", "adaptive", -1),
			quote("720p", "16:9", 4),
			quote("720p", "16:9", 15),
			quote("720p", "16:9", 5, ["video"]),
		])
			expect(invalid).not.toHaveProperty("advertisedUnitRate");
	});
	test(`${model} does not borrow a rate from another guide, tier, edition or operation`, () => {
		const input = {
			...seedance("720p", ["image"]),
			model,
			operation: "animate",
			options: { resolution: "720p", duration: 5 },
			count: 1,
			retryLimit: 0,
		};
		const wrongGuide = feedWith({
			models: {
				...seedance2Models,
				[model]: {
					...seedance2Guide,
					source: model === "seedance-2" ? "seedance-2-fast" : "seedance-2",
				},
			},
			rates: seedance2Rows,
		});
		const missingTier = feedWith({
			models: seedance2Models,
			rates: seedance2Rows.filter(
				(row) =>
					row.model !== model ||
					row.tier.resolution !== "720p" ||
					row.tier.has_video_input !== "false",
			),
		});
		const untagged = feedWith({
			models: seedance2Models,
			rates: seedance2Rows.map((row) => {
				if (row.model !== model) return row;
				const { duration, ...tier } = row.tier;
				return { ...row, tier };
			}),
		});
		for (const feed of [toapisRates, wrongGuide, missingTier, untagged])
			expect(estimatePrice(feed, input, now)).toEqual({ ...unknown, reason: "rate-unavailable" });
		for (const duration of [4, 15, "5", undefined]) {
			const options = { ...input.options, duration };
			expect(estimatePrice(seedance2Rates, { ...input, options }, now)).toEqual({
				...unknown,
				reason: "rate-unavailable",
			});
		}
		for (const change of [
			{ operation: "interpolate" },
			{ sourceKinds: ["video"] },
			{ sourceKinds: ["audio"] },
		] as const)
			expect(estimatePrice(seedance2Rates, { ...input, ...change }, now)).toEqual({
				...unknown,
				reason: "unsupported-input",
			});
		for (const change of [
			{ operation: "generate" },
			{ operation: "edit", sourceKinds: ["video"] },
			{ model: `${model}-global` },
		] as const)
			expect(estimatePrice(seedance2Rates, { ...input, ...change }, now)).toEqual({
				...unknown,
				reason: "unsupported-model",
			});
	});
}

const flashModel = "seedance-2-5-flash";
const flashRates = feedWith({
	models: {
		...toapisSnapshot.models,
		[flashModel]: { ...toapisSnapshot.models["seedance-2-5"], source: flashModel },
	},
	rates: [
		...toapisSnapshot.rates,
		{ model: flashModel, tier: { resolution: "480p", has_video_input: "false" }, usd: "3.25" },
		{ model: flashModel, tier: { resolution: "720p", has_video_input: "false" }, usd: "4.75" },
		{ model: flashModel, tier: { resolution: "480p", has_video_input: "true" }, usd: "2.25" },
		{ model: flashModel, tier: { resolution: "720p", has_video_input: "true" }, usd: "2.75" },
	],
});

test.each([
	["first-frame-to-video", [httpFirst]],
	["first-and-last-frame-to-video", [first, last]],
] as const)("Flash %s quotes only its fresh no-video tier", (operation, frames) => {
	const model = flashModel;
	const row: PricedRow = {
		key: { provider: "toapis", model, route: "POST /v1/videos/generations", operation },
		rateKey: model,
		basis: "fixture-basis",
		price: undefined,
		fields: [],
	};
	const toapis = decodeToapisPricingFeed(flashRates);
	if (!toapis) throw new Error("Invalid Flash pricing fixture.");
	const expiry = toapisRateExpiryMs(toapis, model);
	const unknown = { status: "unknown", maxAttempts: 1 } as const;
	const body = {
		model,
		prompt: "Animate",
		image_with_roles: frames,
		resolution: "720p",
		video_operation: "generate",
		aspect_ratio: "adaptive",
		duration: 5,
		seed: 0,
		watermark: false,
		generate_audio: true,
		output_format: "mp4",
		return_last_frame: false,
		disable_nsfw: false,
	};
	for (const [resolution, usd] of [
		["480p", "3.25"],
		["720p", "4.75"],
	]) {
		expect(
			estimateDerivedPrice({ toapis }, row, { ...body, resolution }, expiry - 1),
		).toMatchObject({
			...unknown,
			reason: "token-usage-unknown",
			advertisedUnitRate: {
				unit: "million-total-tokens",
				usd,
				source: { url: "https://toapis.com/model-guide/seedance-2-5-flash" },
				expiresAt: new Date(expiry).toISOString(),
			},
		});
	}
	for (const change of [
		{ image_with_roles: [] },
		{ image_with_roles: [last] },
		{ image_with_roles: [last, first] },
		{ image_with_roles: frames.length === 1 ? [first, last] : [first] },
		{ video_with_roles: [video] },
		{ audio_with_roles: [audio] },
		{ resolution: "1080p" },
		{ resolution: "720P" },
	]) {
		expect(estimateDerivedPrice({ toapis }, row, { ...body, ...change }, now)).toEqual({
			...unknown,
			reason: "unsupported-input",
		});
	}
});

test.each([
	["animate", ["image"]],
	["interpolate", ["image", "image"]],
] as const)("Flash %s needs the exact image count and its own rate", (operation, kinds) => {
	const input = {
		...seedance("720p", kinds),
		model: flashModel,
		operation,
		count: 1,
		retryLimit: 0,
	};
	expect(estimatePrice(toapisRates, input, now)).toEqual({
		status: "unknown",
		reason: "rate-unavailable",
		maxAttempts: 1,
	});
	const wrongGuide = structuredClone(flashRates);
	wrongGuide.models[flashModel].source = "seedance-2-5";
	expect(estimatePrice(wrongGuide, input, now)).toEqual({
		status: "unknown",
		reason: "rate-unavailable",
		maxAttempts: 1,
	});
	const other = operation === "animate" ? "interpolate" : "animate";
	for (const change of [{ operation: other }, { sourceKinds: kinds.map(() => "video" as const) }])
		expect(estimatePrice(flashRates, { ...input, ...change }, now)).toEqual({
			status: "unknown",
			reason: "unsupported-input",
			maxAttempts: 1,
		});
});

test("Flash text and reference generation do not inherit frame rates", () => {
	for (const kinds of [[], ["image"]] as const) {
		const input = { ...seedance("720p", kinds), model: flashModel, count: 1, retryLimit: 0 };
		expect(estimatePrice(flashRates, input, now)).toEqual({
			status: "unknown",
			reason: "unsupported-model",
			maxAttempts: 1,
		});
	}
});

test("Flash edit shows only the fresh Flash rate for one video at the selected tier", () => {
	const model = "seedance-2-5-flash";
	const input: PriceInput = {
		...seedance("720p", ["video"]),
		model,
		operation: "edit",
		count: 1,
		retryLimit: 0,
	};
	const feed = toapisFeed({
		...toapisSnapshot,
		models: {
			...toapisSnapshot.models,
			[model]: { ...toapisSnapshot.models["seedance-2-5"], source: model },
		},
		rates: [
			...toapisSnapshot.rates,
			{ model, tier: { resolution: "720p", has_video_input: "true" }, usd: "3.25" },
			{ model, tier: { resolution: "480p", has_video_input: "false" }, usd: "8" },
		],
	});
	expect(estimatePrice(toapisRates, input, now)).toMatchObject({
		status: "unknown",
		reason: "rate-unavailable",
	});
	const options = { ...input.options, watermark: false };
	expect(estimatePrice(feed, { ...input, options }, now)).toMatchObject({
		reason: "unsupported-input",
	});
	const fresh = estimatePrice(feed, input, now);
	expect(fresh).toMatchObject({
		status: "unknown",
		reason: "token-usage-unknown",
		advertisedUnitRate: {
			usd: "3.25",
			source: { url: "https://toapis.com/model-guide/seedance-2-5-flash" },
		},
	});
	expect(estimatePrice(feed, { ...input, options: { resolution: "480p" } }, now)).toMatchObject({
		status: "unknown",
		reason: "rate-unavailable",
	});
	expect(estimatePrice(feed, input, now + 30 * day)).toMatchObject({
		status: "unknown",
		reason: "expired-feed",
	});
	for (const sourceKinds of [[], ["image"], ["video", "video"]] as const)
		expect(
			estimatePrice(feed, { ...input, sourceKinds, sourceCount: sourceKinds.length }, now),
		).toMatchObject({ status: "unknown", reason: "unsupported-input" });
});

test("Seedream 5.5 Standard leaves the text and edit quotes unchanged", () => {
	const feed = decodeToapisPricingFeed(toapisRates);
	for (const priced of [image, { ...image, operation: "edit" as const, sourceCount: 2 }]) {
		const quote = estimatePrice(feed, priced, now);
		expect(quote.status).toBe("known");
		expect(
			estimatePrice(
				feed,
				{
					...priced,
					options: { ...priced.options, optimize_prompt_options: { mode: "standard" } },
				},
				now,
			),
		).toEqual(quote);
	}
});
