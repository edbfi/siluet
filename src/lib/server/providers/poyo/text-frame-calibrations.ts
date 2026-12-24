import { seedanceFrameIssuanceDigests } from "./seedance-frame-calibrations";
import {
	historicalSeedanceAllowances,
	matchesTextFrameIssuer,
	standardAutoDigest,
	standardFixedDigest,
	type TextFrameAllowance,
	type TextFrameIssuer,
	type TextFrameModel,
	textFrameProfiles,
} from "./text-frame-qualification";

export type TextFramePeaks = {
	readonly linuxArm64: number;
	readonly linuxX64: number;
};

export type TextFrameCalibration = {
	readonly model: TextFrameModel;
	readonly digest: string;
	readonly allowances: readonly TextFrameAllowance[];
	readonly verifier: TextFramePeaks;
	readonly automaticSave: TextFramePeaks;
	readonly videoDelivery: TextFramePeaks;
	readonly mixedDelivery: TextFramePeaks;
};

// PR #213, run 48711412292 attempt 1, checkout 16a5b02c772a07c74fd62c0dd4518e1f619f89a9
// (same tree as c9e6a1a). Reproduce from the GALLERY-G14C records for each digest below.
// Verifier entries are the per-runner maxima of the isolated fixtures. Save and delivery
// entries are the ordinary-frame control peaks, all in bytes.
// Linux arm64: https://github.com/edbfi/siluet/actions/runs/48711412292/job/149735438915
// macOS arm64: https://github.com/edbfi/siluet/actions/runs/48711412292/job/149735438835
// Linux x64: https://github.com/edbfi/siluet/actions/runs/48711412292/job/149735438941
const historical = [
	{
		model: "seedance-2",
		digest: standardFixedDigest,
		allowances: ["seedance-2-1080p-4x3-v1", "seedance-2-1080p-3x4-v1", "seedance-2-1080p-21x9-v1"],
		verifier: { linuxArm64: 87_703_552, macOSArm64: 43_713_536 },
		automaticSave: { linuxArm64: 195_420_160, macOSArm64: 112_527_360 },
		videoDelivery: { linuxArm64: 186_040_320, macOSArm64: 110_987_264 },
		mixedDelivery: { linuxArm64: 942_125_056, macOSArm64: 857_018_368 },
	},
	{
		model: "flux-3/text-to-video",
		digest: "0114e7dd5a100be5ee65b6aefe5ad0bb7d49849ec26823d702ec5edcbf9f1423",
		allowances: [
			"flux-3-text-1080p-21x9-v1",
			"flux-3-text-1080p-2x1-v1",
			"flux-3-text-1080p-16x9-v1",
			"flux-3-text-1080p-9x16-v1",
		],
		verifier: { linuxArm64: 88_051_712, macOSArm64: 43_320_320 },
		automaticSave: { linuxArm64: 194_551_808, macOSArm64: 111_790_080 },
		videoDelivery: { linuxArm64: 183_713_792, macOSArm64: 111_052_800 },
		mixedDelivery: { linuxArm64: 943_632_384, macOSArm64: 786_698_240 },
	},
] as const;

// PR #724, run 51366406835 attempt 1, checkout 5883100fce1295a22bc5050ae0df25a9ebebdeac, Bun 1.5.0.
// GALLERY-G14C bytes for the expanded row only. Verifier takes the four isolated clips' maximum.
// Save and delivery use the 1440 × 1440 ordinary-frame control for each scenario.
// Linux arm64: https://github.com/edbfi/siluet/actions/runs/51366406835/job/158699636421
// Linux x64: https://github.com/edbfi/siluet/actions/runs/51366406835/job/158699635851
const linux: readonly TextFrameCalibration[] = [
	{
		model: "seedance-2",
		digest: standardAutoDigest,
		allowances: ["seedance-2-1080p-4x3-v1", "seedance-2-1080p-3x4-v1", "seedance-2-1080p-21x9-v1"],
		verifier: { linuxArm64: 82_362_368, linuxX64: 78_405_632 },
		automaticSave: { linuxArm64: 204_230_656, linuxX64: 208_846_848 },
		videoDelivery: { linuxArm64: 187_703_296, linuxX64: 193_273_856 },
		mixedDelivery: { linuxArm64: 796_704_768, linuxX64: 808_177_664 },
	},
];
type IssuedCalibration = TextFrameCalibration | (typeof historical)[number];
export const textFrameCalibrations: readonly IssuedCalibration[] = [...historical, ...linux];

function ceiling(first: number, second: number) {
	if (![first, second].every((peak) => Number.isSafeInteger(peak) && peak > 0))
		throw new Error("Missing or invalid text-frame peaks.");
	const increment = 32 * 1024 * 1024;
	return Math.ceil((1.5 * Math.max(first, second)) / increment) * increment;
}

export function textFrameBudget(peaks: TextFramePeaks) {
	return ceiling(peaks.linuxArm64, peaks.linuxX64);
}

export function textFrameBudgets(calibration: IssuedCalibration) {
	if (!/^[a-f0-9]{64}$/.test(calibration.digest)) throw new Error("Invalid text-frame digest.");
	const { model, digest } = calibration;
	if (!matchesTextFrameIssuer(calibration, model, digest))
		throw new Error(`Invalid allowance scope for issued digest ${digest}.`);
	const budget = (peaks: TextFramePeaks | { linuxArm64: number; macOSArm64: number }) =>
		"linuxX64" in peaks ? textFrameBudget(peaks) : ceiling(peaks.linuxArm64, peaks.macOSArm64);
	const verifier = budget(calibration.verifier);
	if (verifier > 128 * 1024 * 1024) throw new Error("Text-frame verifier exceeds 128 MiB.");
	return {
		verifier,
		automaticSave: budget(calibration.automaticSave),
		videoDelivery: budget(calibration.videoDelivery),
		mixedDelivery: budget(calibration.mixedDelivery),
	};
}

export const historicalSeedanceIssuers = (
	digests: readonly string[] = seedanceFrameIssuanceDigests,
): TextFrameIssuer[] =>
	digests.map((digest) => ({
		model: "seedance-2",
		digest,
		allowances: historicalSeedanceAllowances,
		legacy: true,
	}));

export function textFrameIssuer(model: TextFrameModel, digest: string): TextFrameIssuer {
	return {
		model,
		digest,
		allowances: Object.values(textFrameProfiles[model].frames).map(({ id }) => id),
	};
}

export const g14cTextFrameIssuers: TextFrameIssuer[] = textFrameCalibrations.map((calibration) => {
	textFrameBudgets(calibration);
	const { model, digest, allowances } = calibration;
	return { model, digest, allowances };
});

export const textFrameIssuers: readonly TextFrameIssuer[] = [
	...historicalSeedanceIssuers(),
	...g14cTextFrameIssuers,
];
