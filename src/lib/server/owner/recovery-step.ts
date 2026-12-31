import { randomInt, timingSafeEqual } from "node:crypto";
import { createRecoveryWords } from "../crypto/slot";
import { changeRecoveryWords, type Keyring } from "../storage/keyring";
import { digestOf } from "./credentials";

/**
 * The step in which the owner writes a new recovery key down. Its words are only in memory, and open the
 * studio only once the owner has typed two of them from the copy. An earlier key works until then.
 */
export function createRecoveryStep() {
	const words = createRecoveryWords().split(" ");
	const first = randomInt(words.length);
	const second = (first + 1 + randomInt(words.length - 1)) % words.length;
	const asked = [first, second].sort((a, b) => a - b);
	return {
		words,
		/** Which words are asked for, from 0. */
		asked,
		expires: 0,
		/** Whether these are the words that were asked for. */
		matches(typed: string[]) {
			const digest = (list: string[]) => Buffer.from(digestOf(list.join(" ")));
			const given = typed.map((word) => word.trim().toLowerCase());
			return timingSafeEqual(digest(given), digest(asked.map((at) => words[at])));
		},
		/** The keyring with this recovery key in it. */
		confirm: (directory: string, keyring: Keyring, master: Buffer) =>
			changeRecoveryWords(directory, keyring, master, words.join(" ")),
	};
}
export type RecoveryStep = ReturnType<typeof createRecoveryStep>;
