import {
	type TextFramePeaks,
	textFrameBudget,
} from "../../src/lib/server/providers/poyo/text-frame-calibrations";
import type { C2Case } from "../../tests/fixtures/video/c2-measurement";
import { c2QualificationFixture } from "../../tests/fixtures/video/c2-qualification";
import type { Scenario } from "./text-frame-measurement";

type Calibration = Record<Scenario, TextFramePeaks> & {
	heldDigest: string;
	fixtureDigest: string;
};

// #259 (merged as 2126335f), GALLERY-C2, attempt 1, Bun 1.4.5.
// Linux x64 and arm64: https://github.com/edbfi/siluet/actions/runs/49091477598 (4a384a8d)
// On each Linux runner take the highest isolated verifier peak (slices)
// across the three HEVC fixtures,
// and only the matched 1440 × 1440 AVC controls for Save and both delivery loads.
export const c2Calibration: Calibration = {
	heldDigest: "5fab5f15763264bc81b6c9536362615f5e5037f9fa23a8e6111881558f756137",
	fixtureDigest: "cb9367d108f46bb69b9ff7633eba3b15f7f6a531c5f2707d9137a21791db930d",
	verifier: { linuxArm64: 78_766_080, linuxX64: 80_506_880 },
	automaticSave: { linuxArm64: 196_640_768, linuxX64: 196_599_808 },
	videoDelivery: { linuxArm64: 182_226_944, linuxX64: 189_591_552 },
	mixedDelivery: { linuxArm64: 960_065_536, linuxX64: 930_775_040 },
};

export const c2ClipDigests: Record<C2Case, string> = {
	playable: "a4f2def5a00b57947536a09ad1cc70ecbb24b2ef9aac1b2587856bfbc349ab63",
	maxima: "f798e3ca18a65c3bf9a15146babb1090931ba599a455cb75955dff5643afe0f9",
	slices: "94ec03ba54905e90f64e49915806a4d92dbebe1ba683eacbd0122148ebef489e",
	control: "59de99b30a1407fe11c29db11139942e6d78e70ac710a047b31242cd6d81a04a",
};

export function c2Budgets(calibration: Calibration) {
	const { held, qualified } = c2QualificationFixture();
	if (calibration.heldDigest !== held.contract || calibration.fixtureDigest !== qualified.contract)
		throw new Error("C2 calibration does not match the measured candidate.");
	const verifier = textFrameBudget(calibration.verifier);
	if (verifier > 128 * 1024 * 1024) throw new Error("C2 verifier exceeds 128 MiB.");
	return {
		verifier,
		automaticSave: textFrameBudget(calibration.automaticSave),
		videoDelivery: textFrameBudget(calibration.videoDelivery),
		mixedDelivery: textFrameBudget(calibration.mixedDelivery),
	};
}
