import type { RefusalReason } from "../../core/key-message";

export class AccessError extends Error {
	override name = "AccessError";
	constructor(
		message: string,
		readonly status: 400 | 403 | 409 | 429 | 503,
		readonly reason?: RefusalReason,
	) {
		super(message);
	}
}

export const recoverMessage = "Stop Siluet and run bun run owner:recover to restore access.";
export const staleProof = () =>
	new AccessError("Authorization expired. Start again.", 403, "stale-proof");
export const invalidCode = () =>
	new AccessError(
		"Check the code and device time, or try the next unused code.",
		403,
		"invalid-code",
	);
/** A browser key that already has a live session gets no other. */
export const sessionLive = () =>
	new AccessError("This browser is already signed in. Reload the page.", 409, "session-live");
