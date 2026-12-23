import { c2AutoAdmission } from "./c2-qualification";
import { type TextFramePeaks, textFrameBudget } from "./text-frame-calibrations";

type Peaks = {
	verifier: TextFramePeaks;
	automaticSave: TextFramePeaks;
	videoDelivery: TextFramePeaks;
	mixedDelivery: TextFramePeaks;
};

// #721, GALLERY-C2, attempt 1, Bun 1.5.0, ffeb25dd63bf0377b662ea69f08fab6d40f0cd09.
// https://github.com/edbfi/siluet/actions/runs/51353705410
// Linux x64 job 158655646630 and arm64 job 158655647024. Use each runner's
// highest isolated HEVC verifier peak and the three matched AVC control peaks.
const fixtureDigest = "9479ab462e7d9088ad8fb596573980a07574601d4d69d395531b9ccbdc3de70c";
export const c2AutoCalibration = {
	heldDigest: "5824c497e9aa1d96618bb7005fca717cda4440a2a72bca67b9e9d6c5895c3328",
	fixtureDigest,
	admissionDigest: "d4bf2a2215a6eb18ccb57f43755c2fd3c8ee42d9b80b4df03c2db4e26fdbbb3d",
	verifier: { linuxX64: 66_670_592, linuxArm64: 65_486_848 },
	automaticSave: { linuxX64: 212_078_592, linuxArm64: 196_251_648 },
	videoDelivery: { linuxX64: 193_716_224, linuxArm64: 186_806_272 },
	mixedDelivery: { linuxX64: 813_559_808, linuxArm64: 797_003_776 },
};

export function c2AutoBudgets(calibration = c2AutoCalibration) {
	if (
		calibration.heldDigest !== c2AutoAdmission.heldDigest ||
		calibration.fixtureDigest !== fixtureDigest ||
		calibration.admissionDigest !== c2AutoAdmission.digest
	)
		throw new Error("C2 Auto calibration does not match the measured candidate.");
	return c2WorkloadBudgets(calibration);
}

/** Apply the same four ceilings to each issuance's own pair of Linux measurements. */
export function c2WorkloadBudgets(calibration: Peaks) {
	const verifier = textFrameBudget(calibration.verifier);
	if (verifier > 128 * 1024 * 1024) throw new Error("C2 verifier exceeds 128 MiB.");
	return {
		verifier,
		automaticSave: textFrameBudget(calibration.automaticSave),
		videoDelivery: textFrameBudget(calibration.videoDelivery),
		mixedDelivery: textFrameBudget(calibration.mixedDelivery),
	};
}
