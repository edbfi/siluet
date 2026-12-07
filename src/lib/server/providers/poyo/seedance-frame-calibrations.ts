export type SeedanceFrameCalibration = {
	readonly digest: string;
	/** Peak RSS in MiB for 4:3 and 3:4, in that order. */
	readonly linuxArm64: readonly [number, number];
	readonly macOSArm64: readonly [number, number];
};

// Append reviewed hosted measurements here. Preserve prior digests for existing jobs.
// Until a candidate has a reviewed calibration, both cells remain held.
export const seedanceFrameCalibrations: readonly SeedanceFrameCalibration[] = [];

export function seedanceFrameBudget(calibration: SeedanceFrameCalibration) {
	const peaks = [...calibration.linuxArm64, ...calibration.macOSArm64];
	if (
		!/^[a-f0-9]{64}$/.test(calibration.digest) ||
		!peaks.every((peak) => peak > 0 && Number.isSafeInteger(peak))
	)
		throw new Error("Invalid Seedance frame calibration.");
	return Math.ceil((1.5 * Math.max(...peaks)) / 32) * 32;
}

export const seedanceFrameIssuanceDigests = seedanceFrameCalibrations.map((calibration) => {
	seedanceFrameBudget(calibration);
	return calibration.digest;
});
