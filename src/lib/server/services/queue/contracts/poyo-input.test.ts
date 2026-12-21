import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { slotPlaceholder } from "../../../../shared/image-studio/file-edit";
import { isPoyoHappyWan } from "../../../../shared/media-catalog/poyo-happywan";
import { createDerivedVideoDraft } from "../../../../shared/video-studio/derived-video";
import { klingReferenceKey } from "../../../../shared/video-studio/kling-references";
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
