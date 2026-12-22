import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { canonicalJson } from "../../../../shared/media-catalog/canonical";
import {
	matchesSeedanceGeneration,
	seedanceGenerationV6,
	seedanceProfile,
	seedanceRevision,
} from "./seedance-generation-v6";

const job = {
	provider: "poyo",
	model: "seedance-1.0-pro",
	operation: "text-to-video",
	save_seconds: 10,
} as const;

test("the v6 reader keeps the issued terms across catalog and disclosure changes", () => {
	// The digest dates from the first v6 build, so the earlier catalog must complete it.
	const issued = "695a32515d1b52cfe63fbdee6c81f557e9e06205";
	const terms = [seedanceRevision(issued), seedanceProfile(5), seedanceProfile(10)];
	expect(createHash("sha256").update(canonicalJson(terms)).digest("hex")).toBe(
		"8a6ea0515f2f09296d24864b061634f0e4826919e80806e1d46fa980ddc1aadb",
	);
	const current = "51e1b3557cb54ff486c8781af96f687e151aa3b3";
	expect(seedanceGenerationV6.poyoRevision).toBe(current);
	for (const other of [current, "0460d4a05d59ca95e0b82b8c4d84cbfe0c76c41e", undefined])
		expect(seedanceRevision(other)).toBe(current);
});

test("both 1080p Pro text durations retain the same 10-second preview and scoped evidence", () => {
	for (const duration of [5, 10] as const) {
		const profile = seedanceProfile(duration);
		expect(profile.settings).toEqual({
			duration,
			resolution: "1080p",
			enable_safety_checker: false,
		});
		expect(profile).toMatchObject({
			version: 6,
			rowDigest: "0b2fe43b94c9bde841f3c36b1bfdd84ef5c0536fc0fb9543ef9db11676f362ff",
			evidence: { bytePlus: "d06adbc9b8df8a0ebe5caac98ab991e9b13161a35d357164926c5cc12c9b4a99" },
			frames: 0,
			references: 0,
			referenceAudio: false,
			correlation: null,
			result: { count: 1, roles: ["video"] },
			delivery: {
				capture: { bytes: 536870912 },
				preview: {
					seconds: 10,
					allowance: 1,
					videoSamples: 660,
					audioSamples960: 567,
					bytes: 67108864,
					movieBytes: 4194304,
					displayed: { edge: 2176, area: 2_088_960 },
					coded: { edge: 2176, area: 2_088_960 },
				},
			},
		});
		expect(matchesSeedanceGeneration(JSON.parse(JSON.stringify(profile)), job)).toBeTrue();
	}
});

test("v6 refuses a crossed job or any change to the stored Pro text terms", () => {
	const profile = seedanceProfile(10);
	const { settings, evidence, delivery } = profile;
	const { framing, ...missingFraming } = profile;
	for (const change of [
		{ provider: "toapis" },
		{ model: "seedance-1.0-pro-fast" },
		{ operation: "first-frame-to-video" },
		{ save_seconds: 45 },
	] as const)
		expect(matchesSeedanceGeneration(profile, { ...job, ...change })).toBeFalse();
	expect(matchesSeedanceGeneration(null, job)).toBeFalse();
	expect(matchesSeedanceGeneration(missingFraming, job)).toBeFalse();
	for (const change of [
		{ version: 5 },
		{ rowDigest: "d1a2e15ec54125b57862c70232b25f165ac80cac6ebc26a3e43ee1abdaac4fd7" },
		{ settings: { ...settings, resolution: "720p" } },
		{ settings: { ...settings, duration: 6 } },
		{ settings: { ...settings, enable_safety_checker: true } },
		{ settings: { ...settings, aspect_ratio: "16:9" } },
		{ evidence: { ...evidence, bytePlus: "other" } },
		{ delivery: { ...delivery, notice: "" } },
		{ delivery: { ...delivery, preview: { ...delivery.preview, seconds: 45 } } },
		{ framing: `${framing} 1920 × 1080` },
		{ frames: 1 },
		{ extra: true },
	])
		expect(matchesSeedanceGeneration({ ...profile, ...change }, job)).toBeFalse();
});
