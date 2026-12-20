import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import {
	decodeToapisPricingFeed,
	findToapisRate,
	type ToapisPricingFeed,
} from "../../../../src/lib/shared/pricing/toapis-feed.ts";
import { bestEffortGuides, type GuideSpec } from "./catalog.ts";
import { readGuide } from "./guide.ts";
import {
	bananaGuide,
	bananaRates,
	conversionPage,
	conversionUrl,
	type GuidePage,
	grokImage20,
	guidePage,
	guideUrl,
	plainGuide,
	seedance2Mini,
	seedance25,
	seedream40,
	seedream55,
} from "./guide-pages.ts";
import { collectToapisPricing as collectFeed } from "./source.ts";

/** The feed with its rows expanded, as the collector read them. */
function expand({ tables, rows, ...feed }: ToapisPricingFeed) {
	return {
		...feed,
		rates: rows.map(({ model, tier, usd }) => ({
			model: tables.model[model],
			tier: tables.tier[tier],
			usd,
		})),
	};
}
const collectToapisPricing = async (...args: Parameters<typeof collectFeed>) =>
	expand(await collectFeed(...args));

const imageUrl = guideUrl("doubao-seedream-5-5");
const videoUrl = guideUrl("seedance-2-5");
const bananaModel = "gemini-nano-banana-3";
const bananaUrl = guideUrl(bananaModel);
test("the archived Mini pricing page has the pinned digest and collector contract", async () => {
	const archive = await readFile(new URL("./evidence/seedance-2-mini.html.gz", import.meta.url));
	const html = gunzipSync(archive);
	expect(createHash("sha256").update(html).digest("hex")).toBe(
		"96164c3ab199496c3a37ddce43c52f328e53d40870b7de2bea17d20b76917b37",
	);
	const spec = bestEffortGuides.find(({ model }) => model === "seedance-2-mini");
	if (!spec) throw new Error("Missing Mini pricing spec.");
	const parsed = readGuide(html.toString(), spec);
	expect(parsed.rates).toEqual([
		{ tier: { has_video_input: "false", resolution: "480p" }, usd: "1.88806" },
		{ tier: { has_video_input: "false", resolution: "720p" }, usd: "1.88806" },
		{ tier: { has_video_input: "true", resolution: "480p" }, usd: "1.149254" },
		{ tier: { has_video_input: "true", resolution: "720p" }, usd: "1.149254" },
	]);
});

const observed = new Date("2026-12-04T15:00:00.123Z");
const images = guidePage(seedream55);
const videos = guidePage(seedance25);

function html(body: string, headers: HeadersInit = {}): Response {
	return new Response(body, {
		headers: { "Content-Type": "text/html; charset=utf-8", ...headers },
	});
}

const bestEffortUrls = bestEffortGuides.map(({ slug }) => guideUrl(slug));
// Reuse the grid layouts with distinct synthetic prices for each edition and tier.
const fiveSecondGuides: GuidePage[] = [
	{ model: "seedance-2", title: "Seedance 2.0", tiers: seedance25.tiers },
	{
		model: "seedance-2-fast",
		title: "Seedance 2 Fast",
		tiers: seedance2Mini.tiers,
		others: {
			"seedance-2-fast-ext": {
				model: "seedance-2-fast-ext",
				rows: [{ params: { duration: "10s" } }],
			},
		},
	},
].map(({ model, tiers, ...rest }) => ({
	...rest,
	model,
	slug: model,
	unit: "1M total tokens",
	tiers: tiers.map((row, index) => {
		const unitPrice = (model === "seedance-2" ? 6 : 4) + index / 10;
		return { ...row, unitPrice, shown: `$${unitPrice}`, params: { ...row.params, duration: "5s" } };
	}),
}));
const authoredGuides = [bananaGuide, seedance2Mini, ...fiveSecondGuides];
const pages = new Map([
	[conversionUrl, conversionPage],
	[imageUrl, images],
	[videoUrl, videos],
	...bestEffortGuides.map(
		(spec) =>
			[
				guideUrl(spec.slug),
				guidePage(authoredGuides.find(({ model }) => model === spec.model) ?? plainGuide(spec)),
			] as const,
	),
]);
const shipped = new Map([...pages].slice(0, 3));

const bananaSpec = bestEffortGuides.find(({ model }) => model === bananaModel);
if (!bananaSpec || !("ordinaryTask" in bananaSpec) || !bananaSpec.ordinaryTask)
	throw new Error("Missing Nano Banana 3 Standard pricing spec.");
const generationUrl =
	"https://docs.toapis.com/docs/en/api-reference/images/gemini-nano-banana-3/generation.md";
const generation =
	"# Fixture generation contract\nRequest one image with up to fourteen references. Pay per image delivered.\n";
const fixtureBananaSpec = {
	...bananaSpec,
	ordinaryTask: {
		...bananaSpec.ordinaryTask,
		markdownSha256: createHash("sha256").update(generation).digest("hex"),
	},
};
const fixtureGuides = bestEffortGuides.map((spec) =>
	spec.model === bananaModel ? fixtureBananaSpec : spec,
);
const generationPage = () =>
	new Response(generation, { headers: { "content-type": "text/markdown" } });
const fixturePage = (url: string, headers?: HeadersInit) =>
	url === generationUrl ? generationPage() : html(pages.get(url) ?? "", headers);

test("collects Nano Banana 3 Standard's four ordinary tiers with fourteen references", async () => {
	const fetchSource = async (url: string, init: RequestInit) => {
		if (url === generationUrl) {
			expect(init.credentials).toBe("omit");
			expect(init.redirect).toBe("error");
			expect(new Headers(init.headers).get("accept")).toBe("text/markdown");
			return generationPage();
		}
		if (url === bananaUrl) return html(guidePage(bananaGuide), { Age: "120" });
		return html(shipped.get(url) ?? "");
	};
	const collected = await collectFeed(fetchSource, observed, [fixtureBananaSpec]);
	const decoded = decodeToapisPricingFeed(JSON.parse(JSON.stringify(collected)));
	if (!decoded) throw new Error("The generated v1 feed does not decode.");
	for (const [resolution] of bananaRates) {
		// Older readers look up the resolution alone and must miss every unit rate.
		expect(findToapisRate(decoded, bananaModel, { resolution })).toBeUndefined();
	}
	const feed = expand(decoded);
	expect(feed.models[bananaModel]).toMatchObject({
		source: bananaModel,
		unit: "request",
		cacheAgeSeconds: 120,
		references: { covered: 14 },
	});
	expect(feed.rates.filter(({ model }) => model === bananaModel)).toEqual(
		bananaRates.map(([resolution, usd]) => ({
			model: bananaModel,
			tier: { resolution, basis: "delivered" },
			usd: String(usd),
		})),
	);
});

test("a changed Standard notice drops all four rates and leaves other guides intact", async () => {
	const feed = await collectToapisPricing(
		async (url) =>
			url === bananaUrl
				? html(guidePage(bananaGuide).replace("30 images", "20 images"))
				: fixturePage(url),
		observed,
		fixtureGuides,
	);
	expect(feed.gaps).toEqual({ [bananaModel]: "changed" });
	expect(feed.models).not.toHaveProperty(bananaModel);
	expect(feed.rates.some(({ model }) => model === bananaModel)).toBe(false);
});

test.each([
	[
		"changed Markdown",
		() => new Response(`${generation}\n`, { headers: { "content-type": "text/markdown" } }),
		"changed",
	],
	["unavailable Markdown", () => new Response(null, { status: 503 }), "unavailable"],
	[
		"a byte order mark before matching text",
		() => new Response(`\uFEFF${generation}`, { headers: { "content-type": "text/markdown" } }),
		"changed",
	],
	["rate-limited documentation", () => new Response(null, { status: 429 }), "unavailable"],
	["wrong content type", () => html(generation), "unavailable"],
	["no reviewed pin", () => null, "changed"],
] satisfies [string, () => Response | null, "changed" | "unavailable"][])(
	"gaps Standard alone for %s",
	async (label, response, gap) => {
		const other = bestEffortGuides[0];
		const spec: GuideSpec =
			label === "no reviewed pin"
				? {
						...fixtureBananaSpec,
						ordinaryTask: { ...fixtureBananaSpec.ordinaryTask, markdownSha256: null },
					}
				: fixtureBananaSpec;
		const feed = await collectToapisPricing(
			async (url) => (url === generationUrl ? (response() ?? html("")) : fixturePage(url)),
			observed,
			[spec, other],
		);
		expect(feed.gaps).toEqual({ [bananaModel]: gap });
		expect(Object.keys(feed.models).sort()).toEqual([
			"doubao-seedream-4-0",
			"doubao-seedream-5-5",
			"seedance-2-5",
		]);
	},
);

test("collects the shipped models' advertised rates with each page's age", async () => {
	const requested: string[] = [];
	const feed = await collectToapisPricing((url, init) => {
		requested.push(url);
		expect(init.method).toBe("GET");
		expect(init.credentials).toBe("omit");
		expect(init.redirect).toBe("error");
		expect(new Headers(init.headers).get("cookie")).toBeNull();
		expect(new Headers(init.headers).get("authorization")).toBeNull();
		expect(init.signal).toBeInstanceOf(AbortSignal);
		const body = shipped.get(url);
		if (body === undefined) return Promise.resolve(new Response("Not found", { status: 404 }));
		return Promise.resolve(
			html(body, url === conversionUrl ? { Age: "15" } : url === imageUrl ? { Age: "3600" } : {}),
		);
	}, observed);
	expect(requested).toEqual([
		conversionUrl,
		imageUrl,
		videoUrl,
		...bestEffortUrls.map((url) => (url === bananaUrl ? generationUrl : url)),
	]);
	expect(feed).toEqual({
		provider: "toapis",
		observedAt: "2026-12-04T15:00:00Z",
		creditsPerUsd: "200",
		conversion: { cacheAgeSeconds: 15, receiptDelaySeconds: 0 },
		models: {
			"doubao-seedream-5-5": {
				source: "doubao-seedream-5-5",
				unit: "request",
				cacheAgeSeconds: 3600,
				receiptDelaySeconds: 0,
				references: { covered: 0, usdEach: "0.0064" },
			},
			"seedance-2-5": {
				source: "seedance-2-5",
				unit: "million-total-tokens",
				cacheAgeSeconds: null,
				receiptDelaySeconds: 0,
			},
		},
		gaps: Object.fromEntries(bestEffortGuides.map(({ model }) => [model, "unavailable"])),
		rates: [
			...(
				[
					["1K", "0.016"],
					["1.5K", "0.016"],
					["2K", "0.028"],
					["3K", "0.0632"],
				] as const
			).map(([resolution, usd]) => ({
				model: "doubao-seedream-5-5",
				tier: { resolution },
				usd,
			})),
			...(
				[
					["false", "480p", "10"],
					["false", "720p", "10"],
					["false", "1080p", "11"],
					["false", "4k", "4.7"],
					["true", "480p", "6"],
					["true", "720p", "6"],
					["true", "1080p", "6.571429"],
					["true", "4k", "2.9"],
				] as const
			).map(([has_video_input, resolution, usd]) => ({
				model: "seedance-2-5",
				tier: { has_video_input, resolution },
				usd,
			})),
		],
	});
});

test.each([302, 403, 429])(
	"stops on HTTP %i without retrying or fetching more pages",
	async (status) => {
		let requests = 0;
		await expect(
			collectToapisPricing(() => {
				requests++;
				return Promise.resolve(new Response("response body", { status }));
			}, observed),
		).rejects.toThrow(`HTTP ${status}`);
		expect(requests).toBe(1);
	},
);

test("rejects a challenge even if it returns HTTP 200", async () => {
	await expect(
		collectToapisPricing(
			() => Promise.resolve(html(conversionPage, { "cf-mitigated": "challenge" })),
			observed,
		),
	).rejects.toThrow("challenge");
});

test.each([
	["conversion changed", conversionPage.replace("0.005", "0.01"), "credit conversion"],
	["wrong canonical", conversionPage.replace(conversionUrl, imageUrl), "canonical URL"],
	["challenge HTML", "<html><title>Just a moment...</title></html>", "canonical URL"],
	["invalid cache age", conversionPage, "cache age"],
])("rejects %s", async (reason, body, message) => {
	await expect(
		collectToapisPricing(
			() => Promise.resolve(html(body, reason === "invalid cache age" ? { Age: "-1" } : {})),
			observed,
		),
	).rejects.toThrow(message);
});

test("enforces the decoded body limit without relying on Content-Length", async () => {
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(new Uint8Array(400 * 1024));
			controller.enqueue(new Uint8Array(400 * 1024));
			controller.close();
		},
	});
	await expect(
		collectToapisPricing(
			() => Promise.resolve(new Response(body, { headers: { "Content-Type": "text/html" } })),
			observed,
		),
	).rejects.toThrow("size limit");
});

test.each([
	["Seedream 5.5", imageUrl, guidePage({ ...seedream55, title: "Seedream 5.0" })],
	["Seedance 2.5", videoUrl, guidePage({ ...seedance25, chunks: 2, unit: "req" })],
])("fails the run when the shipped %s guide changes", async (title, changed, body) => {
	await expect(
		collectToapisPricing(
			(url) => Promise.resolve(html(url === changed ? body : (pages.get(url) ?? ""))),
			observed,
		),
	).rejects.toThrow(title);
});

test("does not accept another response format", async () => {
	await expect(
		collectToapisPricing(() => Promise.resolve(new Response("{}")), observed),
	).rejects.toThrow("text/html");
});

test("rejects a snapshot with an impossible page cache age", async () => {
	await expect(
		collectToapisPricing(
			async (url) => html(pages.get(url) ?? "", { Age: "9007199254740991" }),
			observed,
		),
	).rejects.toThrow();
});

test.each([1, null])(
	"sequential GETs preserve reported Age %s and each receipt time",
	async (age) => {
		let ms = observed.getTime();
		const feed = await collectToapisPricing(
			async (url) => {
				ms += 2000;
				return fixturePage(url, age === null ? {} : { Age: String(age) });
			},
			() => new Date(ms),
			fixtureGuides,
		);
		// Each page arrives 2 s after the one before it; the last arrives as the run ends.
		const later = bestEffortGuides.length + 1;
		expect(feed.conversion).toEqual({ cacheAgeSeconds: age, receiptDelaySeconds: 4 + 2 * later });
		expect(feed.models["doubao-seedream-5-5"]).toMatchObject({
			cacheAgeSeconds: age,
			receiptDelaySeconds: 2 + 2 * later,
		});
		expect(feed.models["seedance-2-5"]).toMatchObject({
			cacheAgeSeconds: age,
			receiptDelaySeconds: 2 * later,
		});
		expect(feed.models["seedance-2-fast"]).toMatchObject({ receiptDelaySeconds: 0 });
	},
);

test("reads each best-effort model guide at its own slug", async () => {
	const feed = await collectToapisPricing(
		(url) => Promise.resolve(fixturePage(url)),
		observed,
		fixtureGuides,
	);
	expect(feed.gaps).toEqual({});
	expect(feed.rates.filter(({ tier }) => "basis" in tier).map(({ model }) => model)).toEqual(
		Array(4).fill(bananaModel),
	);
	expect(Object.keys(feed.models)).toEqual([
		"doubao-seedream-5-5",
		"seedance-2-5",
		...bestEffortGuides.map(({ model }) => model),
	]);
	expect(feed.models["gpt-image-2.5-flare"]).toMatchObject({ source: "gpt-image-2-5" });
	expect(feed.models["seedance-2-mini"]).toMatchObject({
		source: "seedance-2-mini",
		unit: "million-total-tokens",
	});
	expect(feed.rates.filter(({ model }) => model === "seedance-2-mini")).toEqual([
		{
			model: "seedance-2-mini",
			tier: { has_video_input: "false", resolution: "480p" },
			usd: "1.88806",
		},
		{
			model: "seedance-2-mini",
			tier: { has_video_input: "false", resolution: "720p" },
			usd: "1.88806",
		},
		{
			model: "seedance-2-mini",
			tier: { has_video_input: "true", resolution: "480p" },
			usd: "1.149254",
		},
		{
			model: "seedance-2-mini",
			tier: { has_video_input: "true", resolution: "720p" },
			usd: "1.149254",
		},
	]);
	expect(feed.rates.filter(({ model }) => model === "grok-image-2.0")).toEqual([
		{ model: "grok-image-2.0", tier: { quality: "low", resolution: "1K" }, usd: "0.02" },
	]);
});

test("Standard reconciles its five-second 1080p text tier with the rounded visible price", () => {
	const page = structuredClone(fiveSecondGuides[0]);
	const spec = bestEffortGuides.find(({ model }) => model === page.model);
	const tier = page.tiers[2];
	if (!spec || !tier.params) throw Error("Missing Standard fixture.");
	tier.unitPrice = 7.285714;
	tier.shown = "$7.2857";
	const read = () => readGuide(guidePage(page), spec);
	expect(read().rates).toContainEqual({
		tier: { duration: "5s", resolution: "1080p", has_video_input: "false" },
		usd: "7.285714",
	});
	tier.shown = "$6.5714";
	expect(read).toThrow();
	tier.shown = "$7.2857";
	tier.params.duration = "6s";
	expect(read).toThrow();
	delete tier.params.duration;
	expect(read).toThrow();
});

test("a conflicting duplicate duration cannot supply a five-second Seedance price", () => {
	const page = fiveSecondGuides[0];
	const spec = bestEffortGuides.find(({ model }) => model === page.model);
	if (!spec) throw new Error("Missing Seedance pricing spec.");
	const ambiguous = guidePage(page).replace(
		String.raw`\"duration\":\"5s\"`,
		String.raw`\"duration\":\"6s\",\"duration\":\"5s\"`,
	);
	expect(() => readGuide(ambiguous, spec)).toThrow("duplicate JSON properties");
});

test("Seedance row keys must name the same five-second tier in any order", () => {
	const page = fiveSecondGuides[0];
	const spec = bestEffortGuides.find(({ model }) => model === page.model);
	if (!spec) throw new Error("Missing Seedance pricing spec.");
	const source = guidePage(page);
	const key = "duration=5s|has_video_input=false|resolution=720p";
	const read = (replacement: string) => readGuide(source.replace(key, replacement), spec);
	expect(read("resolution=720p|duration=5s|has_video_input=false")).toEqual(
		readGuide(source, spec),
	);
	for (const bad of [
		`${key}|duration=5s`,
		"duration=5s|duration=5s|resolution=720p",
		key.replace("5s", "6s"),
		key.replace("false", "true"),
		key.replace("720p", "480p"),
	]) {
		expect(() => read(bad)).toThrow("row key");
	}
});

test("a missing or changed five-second quote drops only that Seedance edition", async () => {
	const guides = bestEffortGuides.filter((spec) =>
		fiveSecondGuides.some(({ model }) => spec.model === model),
	);
	for (const [broken, other] of [fiveSecondGuides, fiveSecondGuides.toReversed()]) {
		for (const duration of [undefined, "6s"]) {
			const page = structuredClone(broken);
			const params = page.tiers[1].params;
			if (!params) throw new Error("Missing quote parameters.");
			if (duration) params.duration = duration;
			else delete params.duration;
			const feed = await collectFeed(
				async (url) => (url === guideUrl(page.slug) ? html(guidePage(page)) : fixturePage(url)),
				observed,
				guides,
			);
			expect(feed.gaps).toEqual({ [broken.model]: "changed" });
			for (const { params, unitPrice } of other.tiers) {
				const tier = {
					has_video_input: String(params?.has_video_input),
					resolution: String(params?.resolution),
				};
				expect(findToapisRate(feed, other.model, { ...tier, duration: "5s" })?.usd).toBe(
					String(unitPrice),
				);
				expect(findToapisRate(feed, other.model, tier)).toBeUndefined();
			}
		}
	}
});

test("collects no Kontext, gpt-4o-image, official token-billed image or open-question guide", () => {
	const models = bestEffortGuides.map(({ model }) => model);
	for (const excluded of [
		"flux-kontext-max",
		"flux-kontext-pro",
		"gpt-4o-image",
		"minimax-h3-image",
		"gpt-image-2.5-flare-official",
		"gpt-image-2.5-sunburst-official",
		"gpt-image-2.6-flare-official",
		"gpt-image-2.6-sunburst-official",
		"gemini-3-pro-image-official",
		"gemini-3.1-flash-image-official",
		"gemini-nano-banana-2.1-official",
		"gemini-nano-banana-3-official",
		"gpt-image-2",
		"gpt-image-2-official",
		"gpt-image-2-vip",
		"kling-image-4.0-long",
	])
		expect(models).not.toContain(excluded);
});

test("records a best-effort guide that fails or changes as a gap and reads the rest", async () => {
	const missingRow = guidePage({
		...seedream40,
		record: (record) => ({ ...record, rows: [] }),
	});
	const tokenBilled = guidePage({
		...plainGuide(bestEffortGuides[1]),
		unit: "1M total tokens",
	});
	const changed = new Map([
		[guideUrl("doubao-seedream-4-0"), html(missingRow)],
		[guideUrl("doubao-seedream-4-5"), html(tokenBilled)],
		[guideUrl("flux-2-pro"), new Response("gone", { status: 404 })],
	]);
	const feed = await collectToapisPricing(
		(url) => Promise.resolve(changed.get(url) ?? fixturePage(url)),
		observed,
		fixtureGuides,
	);
	expect(feed.gaps).toEqual({
		"doubao-seedream-4-0": "changed",
		"doubao-seedream-4-5": "changed",
		"flux-2-pro": "unavailable",
	});
	for (const model of Object.keys(feed.gaps)) {
		expect(feed.models).not.toHaveProperty(model);
		expect(feed.rates.some((rate) => rate.model === model)).toBe(false);
	}
	expect(feed.models).toHaveProperty("flux-2-flex");
});

test("records a best-effort guide the feed cannot hold as a gap and keeps the required rates", async () => {
	const spec = (model: string) => {
		const found = bestEffortGuides.find((guide) => guide.model === model);
		if (!found) throw new Error(model);
		return found;
	};
	// A tier value the feed refuses, a covered count over its limit, a cache age older than the
	// clock and more distinct tiers than the published size limit holds.
	const oddTier = plainGuide(spec("flux-2-flex"));
	oddTier.tiers = oddTier.tiers.map((tier) => ({
		...tier,
		label: "1K-HD",
		params: { resolution: "1K-HD" },
	}));
	const manyCovered = guidePage({
		...grokImage20,
		capabilities: {
			reference_image: {
				enabled: true,
				min_count: 0,
				max_count: 20,
				free_count: 20,
				input_image_unit_price: 0.008,
			},
		},
	});
	const large = plainGuide(spec("vidu-image"));
	large.tiers = Array.from({ length: 400 }, (_, index) => {
		const resolution = `R${String(index).padStart(15, "0")}`;
		return { label: resolution, shown: "$0.02", params: { resolution }, unitPrice: 0.02 };
	});
	const changed = new Map([
		[guideUrl("flux-2-flex"), html(guidePage(oddTier))],
		[guideUrl("grok-image-2-0"), html(manyCovered)],
		[
			guideUrl("doubao-seedream-4-0"),
			html(pages.get(guideUrl("doubao-seedream-4-0")) ?? "", { Age: "9007199254740991" }),
		],
		[guideUrl("vidu-image"), html(guidePage(large))],
	]);
	const raw = await collectFeed(
		(url) => Promise.resolve(changed.get(url) ?? fixturePage(url)),
		observed,
		fixtureGuides,
	);
	expect(raw.gaps).toEqual({
		"doubao-seedream-4-0": "changed",
		"flux-2-flex": "changed",
		"grok-image-2.0": "changed",
		"vidu-image": "changed",
	});
	expect(raw.models).toHaveProperty("doubao-seedream-5-5");
	expect(raw.models).toHaveProperty("seedance-2-5");
	expect(raw.models).toHaveProperty("flux-2-pro");
	expect(new TextEncoder().encode(`${JSON.stringify(raw)}\n`).byteLength).toBeLessThanOrEqual(
		16 * 1024,
	);
});

test("a feed near the publish limit fits with every failed page's gap, newline included", async () => {
	const spec = bestEffortGuides.find(({ model }) => model === "vidu-image");
	if (!spec) throw new Error("vidu-image");
	// Every other best-effort page records the longest gap reason. The feed fits with
	// 200 Vidu tiers and crosses the 16 KiB limit at 201, below the 512-row cap.
	for (let count = 199; count <= 206; count++) {
		const large = plainGuide(spec);
		large.tiers = Array.from({ length: count }, (_, index) => {
			const resolution = `R${String(index).padStart(15, "0")}`;
			return { label: resolution, shown: "$0.02", params: { resolution }, unitPrice: 0.02 };
		});
		const loaded = new Map([...shipped, [guideUrl(spec.slug), guidePage(large)]]);
		const raw = await collectFeed(
			(url) =>
				Promise.resolve(
					loaded.has(url) ? html(loaded.get(url) ?? "") : new Response("gone", { status: 404 }),
				),
			observed,
		);
		if (count <= 200) expect(raw.models).toHaveProperty(spec.model);
		else expect(raw.gaps[spec.model]).toBe("changed");
		expect(new TextEncoder().encode(`${JSON.stringify(raw)}\n`).byteLength).toBeLessThanOrEqual(
			16 * 1024,
		);
	}
});

test.each([
	["a rate limit", new Response("slow down", { status: 429 })],
	["a challenge", html("", { "cf-mitigated": "challenge" })],
	[
		"an HTTP 403 challenge",
		new Response(null, { status: 403, headers: { "cf-mitigated": "challenge" } }),
	],
])("stops reading guides after %s and records the rest as gaps", async (_reason, response) => {
	const requested: string[] = [];
	const feed = await collectToapisPricing((url) => {
		requested.push(url);
		return Promise.resolve(url === bestEffortUrls[2] ? response : html(pages.get(url) ?? ""));
	}, observed);
	expect(requested).toEqual([conversionUrl, imageUrl, videoUrl, ...bestEffortUrls.slice(0, 3)]);
	expect(feed.gaps).toEqual(
		Object.fromEntries(bestEffortGuides.slice(2).map(({ model }) => [model, "unavailable"])),
	);
});
