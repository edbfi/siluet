import { expect, test } from "bun:test";
import { toapisFeed, toapisSnapshot } from "../../../../../tests/fixtures/toapis-feed";
import * as videoQueue from "../../../shared/media-catalog/video-queue";
import { estimateDerivedPrice } from "../../../shared/pricing/derived-estimate";
import { decodePricingFeeds } from "../../../shared/pricing/feeds";
import { seedancePricingGuide } from "../../providers/toapis/flash-edit";
import { extEvidenceProblem } from "../../providers/toapis/video/seedance-ext";
import { toapisVideoQueueRowFor } from "../../providers/toapis/video-rows";
import { prepareVideoComposer } from "../video-studio/composer";
import { derivedVideoRows, parseDerivedVideoRequest } from "./derived-video";
import { resolveQueueVideo } from "./derived-video/rows";
import { readDraft } from "./draft-http";

const ext = "seedance-2-ext";
const large = "seedance-2.5-ext";
const links = Array.from(
	{ length: 31 },
	(_, i) => `https://img${i}.example.org/sky?sig=secret${i}#ref`,
);
function request(model = large, count = 11, seconds = 14, size = "16:9") {
	const operation = "image-reference-to-video";
	return {
		operationKey: {
			provider: "toapis",
			model,
			route: "POST /v1/videos/generations",
			operation,
		} as const,
		draft: {
			model,
			operation,
			prompt: "  Follow the kite in image 1.  ",
			options: { seconds, size },
			references: links.slice(0, count),
		},
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	};
}
function resolve(value: unknown) {
	const input = parseDerivedVideoRequest(value, "review");
	return input && resolveQueueVideo(input, derivedVideoRows);
}
test.each([
	[ext, 1, 10, "1:1", true],
	[ext, 9, 15, "21:9", true],
	[ext, 10, 5, "16:9", false],
	[large, 1, 12, "9:16", true],
	[large, 0, 14, "16:9", false],
	[large, 10, 15, "3:4", true],
	[large, 11, 15, "4:3", false],
	[large, 30, 15, "16:9", false],
	[large, 11, 14, "3:4", true],
	[large, 30, 16, "16:9", true],
	[large, 31, 16, "9:16", false],
	[large, 1, 4, "21:9", false],
] as const)("%s with %i images for %i seconds at %s", (model, count, seconds, size, valid) => {
	const result = resolve(request(model, count, seconds, size));
	if (!valid) return expect(result).toBeFalsy();
	expect<unknown>(result?.body).toEqual({
		model,
		prompt: "Follow the kite in image 1.",
		seconds,
		size,
		resolution: "720p",
		reference_images: links.slice(0, count),
		disable_nsfw: false,
	});
});

test("the Ext rate identity is specific to the exact operation and closed wire form", () => {
	const value = resolve(request());
	if (!value) throw Error("Missing Ext descriptor");
	const { row, input } = value;
	const feeds = decodePricingFeeds(toapisFeed(toapisSnapshot));
	const quote = (body: Record<string, unknown>, priced = row) =>
		estimateDerivedPrice(feeds, priced, body, Date.now());
	const max = `https://example.net/${"é".repeat(1014)}`;
	expect(quote({ ...input, reference_images: [max] })).toMatchObject({
		reason: "unsupported-model",
	});
	for (const edit of [
		{ model: "seedance-2-5-ext" },
		{ reference_image: links[0] },
		{ image_with_roles: [] },
		{ duration: 14 },
		{ aspect_ratio: "16:9" },
		{ metadata: {} },
		{ callback_url: links[0] },
		{ trace_id: "id" },
		{ client_business_id: "id" },
		{ count: 1 },
		{ return_last_frame: true },
		{ disable_nsfw: true },
		{ resolution: "480p" },
		{ seconds: "14" },
		{ seconds: 15 },
		{ seconds: 14.5 },
		{ seconds: 31 },
		{ prompt: " " },
		{ prompt: "a".repeat(4001) },
		{ size: "21:9" },
		...[
			[`${max}a`],
			["http://example.org/ref"],
			["https://owner@example.org/ref"],
			[{}],
			links,
			[],
		].map((reference_images) => ({ reference_images })),
	]) {
		expect(quote({ ...input, ...edit })).toMatchObject({ reason: "unsupported-input" });
	}
	for (const changed of [
		{ ...row, rateKey: large },
		{ ...row, key: { ...row.key, operation: "text-to-video" as const }, rateKey: large },
	]) {
		expect(quote(input, changed)).toMatchObject({ reason: "unsupported-input" });
	}
});

test("only Ext reference rows rely on the Ext reference notes and pricing guide", () => {
	const { operationKey } = request();
	const row = derivedVideoRows.row(operationKey);
	if (!row) throw Error("Missing Ext descriptor");
	expect(extEvidenceProblem({ ...row, countNote: undefined })).toBeTruthy();
	const sha256 = seedancePricingGuide.sha256;
	try {
		Object.assign(seedancePricingGuide, { sha256: "0".repeat(64) });
		expect(resolve(request())).toBeNull();
		expect(resolve(request(ext, 9))).toBeNull();
		const { operationHolds } = prepareVideoComposer(videoQueue, null);
		for (const model of [ext, large]) {
			expect(operationHolds.find((hold) => hold.model === model)?.operations).toEqual([
				"image-reference-to-video",
			]);
		}
		expect(toapisVideoQueueRowFor({ ...operationKey, operation: "text-to-video" })?.contract).toBe(
			"5dcff435ea022b754dfaee9b7ee315247ee0fe6a353e07eaa32fe68b91cf8eaf",
		);
	} finally {
		Object.assign(seedancePricingGuide, { sha256 });
	}
});

test("Ext drafts preserve link bytes and ordering and refuse aliases and lossy seconds", async () => {
	const base = request();
	const { draft } = base;
	const links = [
		`https://example.net/${"é".repeat(1014)}`,
		draft.references[1],
		draft.references[1],
	];
	const valid = { ...base, draft: { ...draft, references: links.map((link) => ` ${link} `) } };
	expect(resolve(valid)?.input.reference_images).toEqual(links);
	for (const edit of [
		{ references: [`${links[0]}a`] },
		{ references: ["http://example.net"] },
		{ references: ["https://127.0.0.1"] },
		{ options: { ...draft.options, duration: 14 } },
		{ options: { seconds: 4.5, size: "9:16" } },
		{ image_urls: links },
		{ reference_image: links[0] },
		{ client_business_id: "id" },
		{ referenceAudio: links[0] },
	])
		expect(resolve({ ...base, draft: { ...draft, ...edit } })).toBeFalsy();
	for (const action of ["review", "submit"] as const) {
		const body = JSON.stringify({
			...base,
			...(action === "submit" && { acceptTerms: true, acceptUnknown: true, token: "reviewed" }),
		}).replace('"seconds":14', '"seconds":14.0000000000000001');
		const raw = await readDraft(
			new Request("https://studio.test/", { method: "POST", body }),
			"video",
		);
		expect(parseDerivedVideoRequest(raw, action)).toBeNull();
	}
});
