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
	finishing: "Siluet finishes your jobs, then locks. Sign in to go on.",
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
/** `mistyped` words cannot be a recovery key at all. Others are one, but not this studio's. */
export const wrongRecoveryKey = (reason: string) =>
	new AccessError(
		reason === "mistyped"
			? "These are not the 24 words of a recovery key. Check each word."
			: "This recovery key does not open this studio. It may belong to another one, or a newer recovery key has replaced it.",
		403,
	);
/** Before the recovery key was saved for the first time. `place` names the data directory. */
export const setupUnfinished = (place: string) =>
	`Setup was not finished, so this studio has no recovery key and holds no work yet. Sign in with your password to go on. If you forgot it, stop Siluet and start over: delete everything in ${place}, or set SILUET_DATA_DIR to an empty directory.`;
export const backupCodeGiven = () =>
	new AccessError(
		"This is a backup code, which replaces your authenticator. Enter the 24 words of your recovery key.",
		403,
	);
export const recoveryKeyGiven = () =>
	new AccessError(
		"This looks like a recovery key, which replaces your password. Enter a code from your authenticator, or a backup code.",
		403,
		"invalid-code",
	);
/** A browser key that already has a live session gets no other. */
export const sessionLive = () =>
	new AccessError("This browser is already signed in. Reload the page.", 409, "session-live");
