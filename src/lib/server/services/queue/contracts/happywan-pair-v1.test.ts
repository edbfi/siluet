import { expect, test } from "bun:test";
import { happyWanPairProfile, matchesHappyWanPair } from "./happywan-pair-v1";

const settings = {
	model: "happywan",
	duration: 5,
	resolution: "1080p",
	ratio: "16:9",
	audio: true,
	watermark: false,
	reference_task_type: "auto",
	disable_nsfw: false,
	output_format: "mp4",
	return_last_frame: true,
};

test("the frame pair binds two ordered originals to a single ToAPIs video task", () => {
	const profile = happyWanPairProfile(settings);
	if (!profile) throw Error("Missing frame pair profile");
	expect(profile).toMatchObject({
		issuer: "shared-original",
		kind: "video-and-last-frame",
		version: 1,
		operationKey: {
			provider: "toapis",
			model: "happywan",
			operation: "text-to-video",
			route: "POST /v1/videos/generations",
		},
		rowDigest: "69e61e221621a2a166b48e2828939f6e72a014c6033666d465c47333ea44ceac",
		settings,
		result: { count: 1, roles: ["video", "last-frame"] },
		delivery: {
			capture: { bytes: 536870912 },
			totalBytes: 1073741824,
			video: { seconds: 45, allowance: 1, bytes: 67108864 },
			frame: { mime: "image/jpeg", pixels: 20000000, edge: 16384, bytes: 83886080 },
		},
	});
	expect(matchesHappyWanPair(JSON.parse(JSON.stringify(profile)))).toBeTrue();
	for (const mutation of [
		{ version: 4 },
		{ kind: "single-video" },
		{ rowDigest: "other" },
		{ issuer: "other" },
		{ operationKey: { ...profile.operationKey, operation: "first-frame-to-video" } },
		{ result: { count: 2, roles: ["video", "last-frame"] } },
		{ result: { count: 1, roles: ["last-frame", "video"] } },
		{ evidence: { ...profile.evidence, status: "other" } },
		{ delivery: { ...profile.delivery, totalBytes: 536870912 } },
		{ delivery: { ...profile.delivery, video: { ...profile.delivery.video, seconds: 60 } } },
		{ delivery: { ...profile.delivery, frame: { ...profile.delivery.frame, pixels: 67000000 } } },
		{ settings: { ...settings, return_last_frame: false } },
	])
		expect(matchesHappyWanPair({ ...profile, ...mutation })).toBeFalse();
	Object.assign(profile.delivery.video, { seconds: 60 });
	expect(matchesHappyWanPair(profile)).toBeFalse();
});

test("pair settings cannot authorize a different generation mode, media input or output", () => {
	for (const mutation of [
		{ ratio: "7:4" },
		{ return_last_frame: 1 },
		{ reference_task_type: "extend" },
		{ image_with_roles: [] },
		{ model: "happywan-prime" },
		{ disable_nsfw: true },
		{ prompt: "must stay out of the stored profile" },
		{ watermark: null },
	])
		expect(happyWanPairProfile({ ...settings, ...mutation })).toBeNull();
});
