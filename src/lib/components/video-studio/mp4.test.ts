import { expect, test } from "bun:test";
import { flashEditBlocked, measuredReview, mp4Summary, overMiniDuration } from "./mp4.ts";

const clip = (numerator: string, denominator = "1") => ({
	copy: { mp4: { miniDuration: { numerator, denominator } } },
});

test("Mini counts every position, including repeats, against the exact 15-second limit", () => {
	const a = clip("7", "3");
	const b = clip("31", "3");
	expect(overMiniDuration([a])).toBeFalse();
	expect(overMiniDuration([a, b])).toBeFalse();
	expect(overMiniDuration([a, b, a])).toBeFalse();
	expect(overMiniDuration([b, a, b])).toBeTrue();
	expect(overMiniDuration([clip("5"), clip("7"), clip("3000001", "1000000")])).toBeTrue();
});

test("Mini checks ready slots while other clips are pending", () => {
	const waiting = { copy: { mp4: null } };
	expect(overMiniDuration([clip("5"), waiting])).toBeFalse();
	expect(overMiniDuration([clip("5"), waiting, clip("11")])).toBeTrue();
});

test("a pending MP4 always waits for measured terms, even without a server reason", () => {
	const pending = {
		provisional: true as const,
		token: "pending",
		deadline: 100,
		unresolved: [] as string[],
	};
	expect(measuredReview(pending).unresolved).toEqual(["video properties"]);
	const reason = { ...pending, unresolved: ["duration"] };
	expect(measuredReview(reason)).toEqual(reason);
	const ready = { provisional: false as const };
	expect(measuredReview(ready)).toEqual(ready);
});

test("the staged MP4 summary gives playback, dimensions, tracks and size", () => {
	const mp4 = { duration: 2, width: 854, height: 480, codec: "avc1" } as const;
	expect(mp4Summary(mp4, 5000)).toBe(
		"2.000 seconds · 854 × 480 px · H.264 · Video only · 5,000 bytes",
	);
	expect(mp4Summary({ ...mp4, audio: "aac-lc" }, 5000)).toContain("AAC-LC audio");
});

test("a longer counted timeline stays visible when playback rounds to the same millisecond", () => {
	const facts = { duration: 2, width: 854, height: 480, codec: "avc1" } as const;
	expect(
		mp4Summary(
			{ ...facts, miniDuration: { numerator: "2000001", denominator: "1000000", longer: true } },
			5000,
		),
	).toContain("2.000001 seconds counted");
	expect(
		mp4Summary({ ...facts, miniDuration: { numerator: "4", denominator: "2" } }, 5000),
	).not.toContain("counted");
});

test("Flash requires current evidence and both edit acceptances before offering any consent", () => {
	const review = {
		blockers: [],
		terms: "Accept Save limits",
		acceptance: "Accept unknown total",
		evidence: { url: "https://example.com/pricing", date: "2026-12-11" },
	};
	expect(flashEditBlocked(review)).toBeFalse();
	expect(flashEditBlocked({ ...review, blockers: ["Pricing evidence changed"] })).toBeTrue();
	expect(flashEditBlocked({ ...review, evidence: undefined })).toBeTrue();
	expect(flashEditBlocked({ ...review, terms: " " })).toBeTrue();
	expect(flashEditBlocked({ ...review, acceptance: undefined })).toBeTrue();
});

test("a pending Flash clip can open measured Review without final terms", () => {
	expect(flashEditBlocked({ provisional: true, blockers: [] })).toBeFalse();
});

test("the source duration stays below the selected four-second extension total", () => {
	const extension = {
		profile: "extension-mp4-avc1-optional-aac-lc-v1",
		model: "seedance-2-5",
		counted: { numerator: "39999", denominator: "10000" },
		displayRatio: { numerator: "16", denominator: "9" },
	} as const;
	expect(
		mp4Summary({ duration: 3.9999, width: 1280, height: 720, codec: "avc1", extension }, 5000),
	).toContain("3.9999 seconds");
});
