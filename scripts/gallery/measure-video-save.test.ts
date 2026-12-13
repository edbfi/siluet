import { expect, test } from "bun:test";
import { seedanceFrameCalibrations } from "../../src/lib/server/providers/poyo/seedance-frame-calibrations";
import { seedanceMeasurementTerms } from "./measure-video-save";

const issued = {
	digest: "a".repeat(64),
	linuxArm64: [49, 53],
	linuxX64: [55, 70],
} as const;
const next = "b".repeat(64);

test("the first hosted measurements report the candidate without a ceiling", () => {
	expect(seedanceMeasurementTerms(next, [])).toEqual({
		digest: next,
		budgetDigest: null,
		budgetMiB: null,
	});
});

test("the historical Seedance issuance retains its measured ceiling", () => {
	const [original] = seedanceFrameCalibrations;
	expect(seedanceMeasurementTerms(null, [original]).budgetMiB).toBe(128);
});

test.each([next, null])(
	"a re-pin to %s keeps the latest issued ceiling for both frames",
	(digest) => {
		const prior = {
			...issued,
			digest: "c".repeat(64),
			linuxArm64: [25, 30] as const,
			linuxX64: [27, 30] as const,
		};
		expect(seedanceMeasurementTerms(digest, [prior, issued])).toEqual({
			digest,
			budgetDigest: issued.digest,
			budgetMiB: 128,
		});
	},
);
