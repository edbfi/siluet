/** G14b applies to these two exact cells on the standard Seedance 2 text route. */
export const seedanceFrameSaveSeconds = 15;
export const seedanceFrameAllowances = {
	"4:3": { id: "seedance-2-1080p-4x3-v1", width: 1664, height: 1248 },
	"3:4": { id: "seedance-2-1080p-3x4-v1", width: 1248, height: 1664 },
} as const;

export type SeedanceFrameAllowance =
	(typeof seedanceFrameAllowances)[keyof typeof seedanceFrameAllowances]["id"];

export function seedanceFrameForAllowance(allowance: unknown) {
	return Object.values(seedanceFrameAllowances).find(({ id }) => id === allowance);
}

export function seedanceFrameCell(cell: Readonly<Record<string, unknown>>) {
	if (cell.resolution !== "1080p") return undefined;
	const ratio = cell.aspect_ratio;
	return ratio === "4:3" || ratio === "3:4" ? seedanceFrameAllowances[ratio] : undefined;
}

export function isSeedance2Text(
	key:
		| {
				readonly provider?: string;
				readonly model?: string;
				readonly route?: string;
				readonly operation?: string;
		  }
		| undefined,
) {
	return (
		key?.provider === "poyo" &&
		key.model === "seedance-2" &&
		key.route === "POST /api/generate/submit" &&
		key.operation === "text-to-video"
	);
}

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
