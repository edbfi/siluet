import { expect, test } from "bun:test";
import {
	conversionPage,
	conversionUrl,
	guidePage,
	guideUrl,
	seedance25,
	seedream55,
} from "./guide-pages.ts";
import { collectToapisPricing } from "./source.ts";

const imageUrl = guideUrl("doubao-seedream-5-5");
const videoUrl = guideUrl("seedance-2-5");
const observed = new Date("2026-12-04T15:00:00.123Z");
const images = guidePage(seedream55);
const videos = guidePage(seedance25);

function html(body: string, headers: HeadersInit = {}): Response {
	return new Response(body, {
		headers: { "Content-Type": "text/html; charset=utf-8", ...headers },
	});
}

const pages = new Map([
	[conversionUrl, conversionPage],
	[imageUrl, images],
	[videoUrl, videos],
]);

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
		const body = pages.get(url);
		if (body === undefined) throw new Error("Unexpected request.");
		return Promise.resolve(
			html(body, url === conversionUrl ? { Age: "15" } : url === imageUrl ? { Age: "3600" } : {}),
		);
	}, observed);
	expect(requested).toEqual([conversionUrl, imageUrl, videoUrl]);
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
		gaps: {},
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
	).rejects.toThrow("HTML");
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
				return html(pages.get(url) ?? "", age === null ? {} : { Age: String(age) });
			},
			() => new Date(ms),
		);
		expect(feed.conversion).toEqual({ cacheAgeSeconds: age, receiptDelaySeconds: 4 });
		expect(feed.models["doubao-seedream-5-5"]).toMatchObject({
			cacheAgeSeconds: age,
			receiptDelaySeconds: 2,
		});
		expect(feed.models["seedance-2-5"]).toMatchObject({
			cacheAgeSeconds: age,
			receiptDelaySeconds: 0,
		});
	},
);
