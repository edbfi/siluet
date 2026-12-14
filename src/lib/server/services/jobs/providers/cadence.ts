import type { ProviderId } from "../../../../shared/providers/connections";

type Wait = { readonly initial: number; readonly jitter: number };

/** Every submission path uses the same delay for the first status read. */
export const pollCadence: Record<ProviderId, Wait & { readonly runningVideo?: Wait }> = {
	poyo: { initial: 2_000, jitter: 3_000 },
	toapis: {
		initial: 5_000,
		jitter: 5_000,
		// ToAPIs tasks/video-status.md, in_progress (G13e).
		runningVideo: { initial: 10_000, jitter: 5_000 },
	},
};
