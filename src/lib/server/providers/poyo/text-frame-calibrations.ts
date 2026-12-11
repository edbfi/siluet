import { seedanceFrameIssuanceDigests } from "./seedance-frame-calibrations";
import {
	historicalSeedanceAllowances,
	type TextFrameAllowance,
	type TextFrameIssuer,
	type TextFrameModel,
	textFrameProfiles,
} from "./text-frame-qualification";

export type TextFramePeaks = {
	readonly linuxArm64: number;
	readonly macOSArm64: number;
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

// Add only after the dedicated held-row runs and the offline journeys pass. The verifier
// entries are the per-runner maxima across isolated fixtures. The other entries are ordinary
// frame control peaks. Store bytes, citing the reviewed hosted records with each entry.
export const textFrameCalibrations: readonly TextFrameCalibration[] = [];

export function textFrameBudget(peaks: TextFramePeaks) {
	const { linuxArm64, macOSArm64 } = peaks;
	if (![linuxArm64, macOSArm64].every((peak) => Number.isSafeInteger(peak) && peak > 0))
		throw new Error("Missing or invalid arm64 text-frame peaks.");
	const increment = 32 * 1024 * 1024;
	return Math.ceil((1.5 * Math.max(linuxArm64, macOSArm64)) / increment) * increment;
}

export function textFrameBudgets(calibration: TextFrameCalibration) {
	if (!/^[a-f0-9]{64}$/.test(calibration.digest)) throw new Error("Invalid text-frame digest.");
	const { model, digest, allowances } = calibration;
	const forModel = textFrameIssuer(model, digest).allowances;
	if (
		allowances.length !== forModel.length ||
		new Set(allowances).size !== allowances.length ||
		allowances.some((id) => !forModel.includes(id))
	)
		throw new Error(`Invalid allowance scope for issued digest ${digest}.`);
	const verifier = textFrameBudget(calibration.verifier);
	if (verifier > 128 * 1024 * 1024) throw new Error("Text-frame verifier exceeds 128 MiB.");
	return {
		verifier,
		automaticSave: textFrameBudget(calibration.automaticSave),
		videoDelivery: textFrameBudget(calibration.videoDelivery),
		mixedDelivery: textFrameBudget(calibration.mixedDelivery),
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
