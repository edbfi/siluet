/**
 * Poyo.ai's Seedance 2 frame keys whose Auto the sources describe differently (decisions,
 * "Seedance 2 frame Auto on Poyo.ai"). Siluet offers it as a choice and never picks it.
 */
export const isSeedance2FrameAuto = ({
	provider,
	model,
	operation,
}: {
	readonly provider: string;
	readonly model: string;
	readonly operation: string;
}) =>
	provider === "poyo" &&
	(operation === "first-frame-to-video"
		? ["seedance-2", "seedance-2-fast", "seedance-2-mini"].includes(model)
		: operation === "first-and-last-frame-to-video" &&
			["seedance-2-fast", "seedance-2-mini"].includes(model));

/** Whether a request chose that Auto. */
export const usesSeedance2FrameAuto = (
	key: Parameters<typeof isSeedance2FrameAuto>[0],
	input?: Readonly<Record<string, unknown>>,
) => isSeedance2FrameAuto(key) && input?.aspect_ratio === "auto";
