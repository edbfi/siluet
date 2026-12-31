import { fail } from "@sveltejs/kit";
import type { Door } from "../door";
import { DirectoryError } from "../storage/private-directory";
import { AccessError } from "./errors";

/** What a page says when the owner's change was refused. Any other error is a failure. */
export function refusal(error: unknown) {
	if (error instanceof AccessError) return fail(error.status, { message: error.message });
	if (error instanceof DirectoryError) return fail(503, { message: error.message });
	throw error;
}

/** Take the two words that prove a copy of the recovery key. Answers why not, or null. */
export async function confirmWords(door: Door, session: string, form: FormData) {
	const words = ["first", "second"].map((name) => String(form.get(name) ?? ""));
	try {
		if (await door.confirmRecoveryKey(session, words)) return null;
		return fail(400, { message: "That does not match. Check your copy." });
	} catch (error) {
		return refusal(error);
	}
}
