import { randomInt, timingSafeEqual } from "node:crypto";
import { createRecoveryWords } from "../crypto/slot";
import { changeRecoveryWords, type Keyring } from "../storage/keyring";
import { digestOf } from "./credentials";

/**
 * The step after a claim in which the owner writes the recovery key down. Its words are only in memory,
 * and open the studio only once the owner has typed two of them from the copy.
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
		/** The keyring with the recovery key in it, or null when the words are not the ones asked for. */
		async confirm(directory: string, keyring: Keyring, master: Buffer, typed: string[]) {
			const digest = (list: string[]) => Buffer.from(digestOf(list.join(" ")));
			const given = typed.map((word) => word.trim().toLowerCase());
			if (!timingSafeEqual(digest(given), digest(asked.map((at) => words[at])))) return null;
			return changeRecoveryWords(directory, keyring, master, words.join(" "));
		},
	};
}
export type RecoveryStep = ReturnType<typeof createRecoveryStep>;
