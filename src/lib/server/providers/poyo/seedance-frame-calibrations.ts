export type SeedanceFrameCalibration = {
	readonly digest: string;
	/** Peak RSS in MiB for 4:3 and 3:4, in that order. */
	readonly linuxArm64: readonly [number, number];
	readonly linuxX64: readonly [number, number];
};

// Hosted arm64 readings on 2026-12-07 with Bun 1.4.5. D6 records the jobs and fixture hashes.
const historical = [
	{
		digest: "66a0ba450fd29c0ba459b4060ae9bfb44717d5c567ba1a81eefe1a355fe05c14",
		linuxArm64: [69, 67],
		macOSArm64: [34, 33],
	},
] as const;

// Append reviewed Linux measurements here. Preserve prior digests for existing jobs.
// Until a candidate has a reviewed calibration, both cells remain held.
const linux: readonly SeedanceFrameCalibration[] = [];
type IssuedCalibration = SeedanceFrameCalibration | (typeof historical)[number];
export const seedanceFrameCalibrations: readonly IssuedCalibration[] = [...historical, ...linux];

export function seedanceFrameBudget(calibration: IssuedCalibration) {
	const other = "linuxX64" in calibration ? calibration.linuxX64 : calibration.macOSArm64;
	const peaks = [...calibration.linuxArm64, ...other];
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
