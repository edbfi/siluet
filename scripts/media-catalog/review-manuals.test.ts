import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
	reviewManualProblem,
	reviewManualTerms,
} from "../../src/lib/server/providers/poyo/review-manuals";
import { committedBaseline } from "./drift";
import { renderReviewManuals, reviewManuals, reviewManualsPath } from "./review-manuals";

const pages = committedBaseline().pages;
const h3 = "https://docs.poyo.ai/api-manual/video-series/h3-max.md";
const flux = "https://docs.poyo.ai/api-manual/image-series/flux-3-klein.md";
const ideogram = "https://docs.poyo.ai/api-manual/image-series/ideogram-v4-6-edit.md";
const retirement = "https://docs.poyo.ai/api-manual/video-series/seedance-1-5-pro.md";
const models = [
	"ideogram-v4.6-edit",
	"h3-max",
	"h3-max-turbo",
	"flux-3-klein",
	"flux-3-klein-edit",
	"seedance-1.5-pro",
	"wan-2.7-image",
	"wan-2.7-image-pro",
];

test("the server Review pins derive from the exact OpenAPI model IDs and watched manuals", () => {
	expect(readFileSync(reviewManualsPath, "utf8")).toBe(renderReviewManuals());
	expect(reviewManuals(models, pages)).toEqual({
		"ideogram-v4.6-edit": "486e5ffadcdac0b4340ceb57df23499519a653d64fbd06da8a2ede72fddbcd55",
		"h3-max": "eeb89cf4bd940e772cd1f6286d34d9028eb5f79f88e47ccd905d2b3d4193b646",
		"h3-max-turbo": "725226b2f29c0e567028c4ddf3d5c60500d98cc5650938bfa29fd5c87e6775df",
		"flux-3-klein": "687add0f05de4fb6415b92dc477a7c9c2ec9b9674693648935609e9cfa0b14be",
		"flux-3-klein-edit": "687add0f05de4fb6415b92dc477a7c9c2ec9b9674693648935609e9cfa0b14be",
		"wan-2.7-image": "aa6e227dd3d2908ba12d5e546ab88d70c6c446ddaed77ef2576cf06d019a8b6f",
		"wan-2.7-image-pro": "3b617373a06ad8859f87cb5952594323fa3bc16b4ada93bd7aac28affebd9a96",
	});
});

test("the localized edit manual applies only to the reviewed Ideogram key", () => {
	const model = "ideogram-v4.6-edit";
	const key = {
		provider: "poyo",
		model,
		route: "POST /api/generate/submit",
		operation: "localized-mask-image-edit",
	} as const;
	expect(reviewManualProblem(key)).toBeNull();
	expect(reviewManualProblem(key, {})).toContain("Ideogram 4.6 Edit");
	expect(reviewManualProblem(key, { [model]: "stale" })).toContain("Ideogram 4.6 Edit");
	expect(reviewManualProblem({ ...key, model: "ideogram-v4.5-edit" }, {})).toBeNull();
	expect(reviewManualProblem({ ...key, operation: "reference-image-edit" }, {})).toBeNull();
});

test("Kling 4.5 Preview needs the exact manual on every generation key", () => {
	const model = "kling-4.5-preview";
	for (const operation of [
		"text-to-video",
		"first-frame-to-video",
		"first-and-last-frame-to-video",
	] as const) {
		const key = { provider: "poyo", model, route: "POST /api/generate/submit", operation } as const;
		expect(reviewManualProblem(key)).toBeNull();
		expect(reviewManualProblem(key, {})).toContain("Kling 4.5 Preview");
		expect(reviewManualProblem(key, { [model]: "stale" })).toContain("Kling 4.5 Preview");
	}
});

test("re-pinning one manual changes only its own bindings and a retired-only manual changes none", () => {
	const prior = reviewManuals(models, pages);
	const sha256 = "b".repeat(64);
	const repin = (url: string) =>
		reviewManuals(
			models,
			pages.map((page) => (page.url === url ? { url, sha256 } : page)),
		);
	expect(repin(h3)).toEqual({ ...prior, "h3-max": sha256 });
	expect(repin(flux)).toEqual({ ...prior, "flux-3-klein": sha256, "flux-3-klein-edit": sha256 });
	expect(repin(ideogram)).toEqual({ ...prior, "ideogram-v4.6-edit": sha256 });
	expect(repin(retirement)).toEqual(prior);
});

test("an image model does not inherit the video manual with the same filename", () => {
	expect(reviewManuals(["kling-o3/pro", "kling-o3-image", "kling-o3-image-edit"], pages)).toEqual({
		"kling-o3/pro": "ad11aafcbc4ff9c9dc9b04a050836a315064bef614ec5b051c77ff88bef54e41",
	});
});

test("the Review projection rejects conflicting pins for the same manual", () => {
	expect(() => reviewManuals(models, [...pages, { url: h3, sha256: "c".repeat(64) }])).toThrow(
		"conflicting Review pins",
	);
});

test("the five preserved evidence manuals stay outside the Review pin projection", () => {
	expect(
		reviewManuals(
			[
				"flux-3/text-to-video",
				"seedance-2",
				"seedance-2-fast",
				"seedance-2-mini",
				"wan2.2-text-to-video-fast",
				"omni-flash",
			],
			pages,
		),
	).toEqual({});
});

test("Hailuo 2.3 binds the full OpenAPI pin for both modes and Leonardo only for starts", () => {
	const model = "hailuo-2.3";
	const key = {
		provider: "poyo",
		model,
		route: "POST /api/generate/submit",
		operation: "text-to-video",
	} as const;
	const pin = {
		path: "/api-manual/video-series/hailuo-2-3.json",
		sha256: "5ffddd4eb3a6f092c3cd0ecb14a5965b07761cc87b587f6f10e30badc67b2892",
	};
	const start = { ...key, operation: "first-frame-to-video" } as const;
	const host = "683c843215598fec7f6f1132b10129b88f667fef39198dfb5829a2f565b52fbf";
	const pins = reviewManuals([model], pages, [pin]);
	expect(reviewManualTerms(start, pins)).toEqual([`openapi:sha256:${pin.sha256}`, host]);
	expect(reviewManualProblem(start, pins)).toBeNull();
	for (const stale of [undefined, "changed"]) {
		const missing: Record<string, string> = stale
			? { ...pins, "hailuo-2.3:first-frame-to-video": stale }
			: { [model]: pins[model] };
		expect(reviewManualProblem(start, missing)).toContain("Hailuo");
		expect(reviewManualProblem(key, missing)).toBeNull();
	}
	expect(reviewManualProblem(start, { ...pins, [model]: "stale" })).toContain("Hailuo");
	expect(reviewManualProblem(key)).toBeNull();
	expect(reviewManualProblem(key, reviewManuals([model], pages, []))).toContain("Hailuo");
	expect(reviewManualProblem(key, { [model]: pin.sha256 })).toContain("Hailuo");
	expect(() => reviewManuals([model], pages, [pin, { ...pin, sha256: "changed" }])).toThrow(
		"conflicting Review pins",
	);
});

test("Kling 2.5 text binds all four documents without extending the frame manuals", () => {
	const model = "kling-2.5-turbo-pro";
	const key = {
		provider: "poyo",
		model,
		route: "POST /api/generate/submit",
		operation: "text-to-video",
	} as const;
	const spec = {
		path: "/api-manual/video-series/kling-2-5-turbo-pro.json",
		sha256: "c2cd9e105222d9d51c438a681475f09fd521e5b76349d7fab939c4dd1975b203",
	};
	const pins = reviewManuals([model], pages, [spec]);
	const manual = "aeb0358f00a6833827deb10b66a26f8be548fbc957aa44eb1f0c5fd37474320c";
	expect(reviewManualTerms(key, pins)).toEqual([
		manual,
		spec.sha256,
		"32a8d04237fc448a0664a2adf879772c19c90ee870d22af89cd7eed6c78c96ca",
		"240b2d2e773dba8f1a6b7da51a1ca98ecfa89e854f76e19fbc08de3d1cbd04f2",
	]);
	expect(reviewManualProblem(key, pins)).toBeNull();
	expect(reviewManualTerms({ ...key, operation: "first-frame-to-video" }, pins)).toEqual([manual]);
	expect(reviewManualTerms(key, reviewManuals([model], pages))).toEqual([]);
	expect(reviewManualProblem(key, reviewManuals([model], pages))).toContain("Kling 2.5");
	expect(() => reviewManuals([model], pages, [spec, { ...spec, sha256: "different" }])).toThrow(
		"conflicting Review pins",
	);
});
