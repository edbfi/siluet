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
