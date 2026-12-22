import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { slotPlaceholder } from "../../../../shared/image-studio/file-edit";
import { isPoyoHappyWan } from "../../../../shared/media-catalog/poyo-happywan";
import { createDerivedVideoDraft } from "../../../../shared/video-studio/derived-video";
import { klingReferenceKey } from "../../../../shared/video-studio/kling-references";
import { omniClipLimits } from "../../../../shared/video-studio/omni-clips";
import { videoQueueRowFor, videoQueueRows } from "../../../providers/poyo/video-queue";
import { videoJobContract } from "../contract";
import { derivedVideoRows, resolveDerivedVideo, resolveQueueVideo } from "../derived-video/rows";
import {
	isPoyoInput,
	poyoBinding,
	poyoInputSeconds,
	poyoWireMatches,
	videoInputGuard,
} from "./poyo-input";
import { issuedClips } from "./poyo-input-v2";

test("every ordinary Poyo video input row has a delivery proof and the reviewed Save ceiling", () => {
	for (const { key, frames, references, save } of videoQueueRows) {
		const ordinary = !!(frames || references) && !isPoyoHappyWan(key);
		expect(isPoyoInput(key), JSON.stringify(key)).toBe(ordinary);
		if (ordinary) {
			const seconds = poyoInputSeconds(key) ?? (key.model === "muse-video-2" ? 30 : 60);
			expect(save?.seconds, JSON.stringify(key)).toBe(seconds);
		}
	}
});

test("only file preparation can use an upload placeholder as a starting frame", () => {
	const key = { ...klingReferenceKey, model: "h3-max", operation: "first-frame-to-video" } as const;
	const row = videoQueueRowFor(key);
	assert.ok(row);
	const request = {
		derivedVideo: true,
		key,
		draft: createDerivedVideoDraft(row, "Clouds pass overhead.", [slotPlaceholder(1)]),
		token: undefined,
		acceptUnknown: false,
		acknowledgeD4: false,
	} as const;
	expect(resolveDerivedVideo(request)).not.toBeNull();
	expect(resolveQueueVideo(request, derivedVideoRows, "review")).toBeNull();
});

test.each(["kling-2.1/standard", "hailuo-2.3"])(
	"%s binds one scalar start before and after the upload",
	(model) => {
		const key = {
			...klingReferenceKey,
			model,
			operation: "first-frame-to-video",
		} as const;
		expect(poyoInputSeconds(key)).toBe(10);
		const url = "https://media.example.org/start";
		for (const start of [slotPlaceholder(1), url]) {
			const input = { start_image_url: start };
			expect(poyoWireMatches(key, input, [start])).toBeTrue();
			expect(poyoWireMatches(key, { start_image_url: [start] }, [start])).toBeFalse();
			expect(poyoWireMatches(key, { image_urls: [start] }, [start])).toBeFalse();
			expect(poyoWireMatches(key, { ...input, end_image_url: url }, [start])).toBeFalse();
			expect(poyoWireMatches(key, input, [start, url])).toBeFalse();
			expect(poyoWireMatches(key, input, ["https://media.example.org/other"])).toBeFalse();
		}
	},
);

test("the Gemini Omni proof needs the stored image and clip counts to match every link", () => {
	const key = { ...klingReferenceKey, model: "gemini-omni-1.2-flash" };
	const sign = (...values: unknown[]) =>
		createHmac("sha256", "test").update(JSON.stringify(values)).digest("hex");
	const bind = (counts: Parameters<typeof videoJobContract>[2], links: number, target = key) =>
		poyoBinding(
			sign,
			"job",
			videoJobContract(target, "a".repeat(64), counts),
			"b".repeat(64),
			Array.from({ length: links }, (_, i) => `https://media.example.org/${i}`),
		);
	// Raise an issued ceiling before offering more.
	for (const [model, offer] of Object.entries(omniClipLimits)) {
		const issued = issuedClips({ ...key, model });
		expect(issued?.clips).toBeGreaterThanOrEqual(offer?.max ?? Infinity);
		expect(issued?.images).toBeGreaterThanOrEqual(offer?.images ?? Infinity);
	}
	expect(bind({ references: 10, referenceVideos: 3 }, 13)).toStartWith("poyo2.");
	expect(bind({ referenceVideos: 1 }, 1)).toStartWith("poyo2.");
	for (const [counts, links] of [
		[{ references: 10, referenceVideos: 3 }, 12],
		[{ references: 11, referenceVideos: 2 }, 13],
		[{ references: 9, referenceVideos: 4 }, 13],
		[{ references: 13 }, 13],
		[{ references: 1, referenceVideos: 1, referenceVideo: true }, 2],
	] as const)
		expect(() => bind(counts, links)).toThrow("Missing video input evidence.");
	const urls = ["image", "one", "two"].map((name) => `https://media.example.org/${name}`);
	const input = { reference_image_urls: [urls[0]], reference_video_urls: urls.slice(1) };
	expect(poyoWireMatches(key, input, urls, { referenceVideos: urls.slice(1) })).toBeTrue();
	expect(
		poyoWireMatches(key, input, [urls[0], urls[2], urls[1]], { referenceVideos: urls.slice(1) }),
	).toBeFalse();
	expect(poyoWireMatches(key, input, urls)).toBeFalse();
	// 1.1 allows five images beside its one clip, and Kling 4.0 takes no clip.
	const flash11 = { ...key, model: "gemini-omni-1.1-flash" };
	expect(bind({ references: 5, referenceVideos: 1 }, 6, flash11)).toStartWith("poyo2.");
	expect(() => bind({ references: 6, referenceVideos: 1 }, 7, flash11)).toThrow();
	expect(() => bind({ references: 1, referenceVideos: 1 }, 2, klingReferenceKey)).toThrow();
});

test("no other video input accepts a stored clip count", () => {
	const sign = (...values: unknown[]) =>
		createHmac("sha256", "test").update(JSON.stringify(values)).digest("hex");
	const url = "https://media.example.org/start";
	for (const key of [
		{ ...klingReferenceKey, model: "gemini-omni-1.2-flash", operation: "first-frame-to-video" },
		{ ...klingReferenceKey, model: "pixverse-v7", operation: "first-frame-to-video" },
	] as const) {
		const contract = videoJobContract(key, "a".repeat(64), { frames: ["start"] });
		expect(poyoBinding(sign, "job", contract, "b".repeat(64), [url])).toStartWith("poyo");
		const stray = JSON.stringify({ ...JSON.parse(contract), referenceVideos: 1 });
		expect(() => poyoBinding(sign, "job", stray, "b".repeat(64), [url])).toThrow(
			"Missing video input evidence.",
		);
	}
});

test("the Kling proof covers the start, every reference and every grouped subject view", () => {
	const key = klingReferenceKey;
	const urls = ["start", "scene", "side", "front"].map(
		(name) => `http://media.example.org/${name}?v=1#view`,
	);
	const [start, scene, side, front] = urls;
	const roles = { startImage: start, subjects: [[side, front]] };
	const input = {
		image_urls: [start],
		reference_image_urls: [scene],
		kling_elements: [{ element_input_urls: [side, front] }],
	};
	expect(poyoWireMatches(key, input, urls, roles)).toBe(true);
	expect(poyoWireMatches(key, input, [start, scene, front, side], roles)).toBe(false);
	expect(poyoWireMatches(key, { ...input, reference_video_urls: [] }, urls, roles)).toBe(false);

	const sign = (...values: unknown[]) =>
		createHmac("sha256", "test").update(JSON.stringify(values)).digest("hex");
	const contract = videoJobContract(key, "a".repeat(64), {
		frames: ["start"],
		references: 1,
		subjectViews: [2],
	});
	const binding = poyoBinding(sign, "job", contract, "b".repeat(64), urls);
	const job = { ...key, id: "job", save_seconds: 30, contract, binding };
	const distinct = videoInputGuard(job, sign)?.distinctOutput;
	assert.ok(distinct);
	for (const url of urls)
		expect(distinct(url.replace("http:", "https:").split("#")[0])).toBe(false);
	expect(distinct(front.replace("v=1", "v=2"))).toBe(true);
	for (const change of [
		{ id: "other" },
		{ save_seconds: 15 },
		{ contract: `${contract} ` },
		{ binding: binding.replace("poyo2.", "poyo1.") },
		{ model: "other" },
	])
		expect(videoInputGuard({ ...job, ...change }, sign)).toEqual({ distinctOutput: undefined });
});
