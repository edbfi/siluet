import { sessionClient } from "#lib/session/session-client.ts";
import type { ActionResult } from "$app/forms";

/** What counts after a change of the password or recovery key, for an owner who meets a lock. */
export type Standing = {
	/** No answer came, and the change may have been made. */
	unsure: string;
	done: string;
	/** Nothing was changed. */
	refused: string;
};

/**
 * Follow a change from its request to its answer. The page stays until then, also behind a lock, and
 * the lock dialog says what counts. Call what this returns with the answer, before `update()`. It gives
 * what the page has to say itself, when there was no answer.
 */
export function followChange({ unsure, done, refused }: Standing) {
	const client = sessionClient();
	const release = client.keepPage(unsure);
	return (result: ActionResult) => {
		// Without a session the change was refused. Any other redirect goes on after it.
		const isDone =
			result.type === "success" || (result.type === "redirect" && result.location !== "/sign-in");
		const isUnsent = result.type === "error" && result.error.unsent;
		if (result.type === "error" && !isUnsent) {
			release(unsure);
			return unsure;
		}
		// Siluet could not finish and locks. Its message says what to do.
		if (result.type === "failure" && result.status === 409) release(String(result.data?.message));
		// The page itself shows how it ended, unless it is hidden.
		else if (client.hidden) release(isDone ? done : refused);
		else release(null);
		return isUnsent ? result.error.message : null;
	};
}
