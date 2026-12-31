import type { ClosedReason, RefusalReason } from "../../core/key-message";

export class AccessError extends Error {
	override name = "AccessError";
	constructor(
		message: string,
		readonly status: 400 | 403 | 409 | 423 | 429 | 503,
		readonly reason?: RefusalReason,
	) {
		super(message);
	}
}

const closedMessages = {
	locked: "Siluet is locked. Sign in to go on.",
	locking: "Siluet is locking. Try again in a moment.",
	"recovery-key": "Save your recovery key first.",
} satisfies Record<ClosedReason, string>;
export const closed = (reason: ClosedReason) =>
	new AccessError(closedMessages[reason], 423, reason);
export const recoverMessage =
	"Too many wrong codes. Stop Siluet and run bun run owner:recover to turn off two-step sign-in.";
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
