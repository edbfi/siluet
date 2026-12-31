import { expect, test } from "bun:test";
import { argon2, randomBytes } from "node:crypto";
import { entropyToMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import {
	createPasswordSlot,
	createRecoverySlot,
	createRecoveryWords,
	openPasswordSlot,
	openRecoverySlot,
	ownerProfile,
	type PasswordSlot,
	SlotError,
} from "./slot";

const cheap = { memory: 64, passes: 1, lanes: 4 };
const place = { format: 1, installation: "5b0c9a3e-7f61-4d0e-9a55-0d6c1c1f2a77" };
const elsewhere = { ...place, installation: "00000000-7f61-4d0e-9a55-0d6c1c1f2a77" };
const login = { username: "ada", password: "a sensible local passphrase" };
const master = randomBytes(32);

/** Why this did not open. */
async function reason(work: () => Promise<Buffer> | Buffer) {
	try {
		await work();
	} catch (error) {
		if (error instanceof SlotError) return error.reason;
		throw error;
	}
	return "opened";
}

/** The slot with one bit changed in each byte of a field, one after another. */
function* flipped<T extends object>(slot: T, field: keyof T) {
	const bytes = Buffer.from(slot[field] as string, "base64");
	for (let at = 0; at < bytes.length; at++) {
		const changed = Buffer.from(bytes);
		changed[at] ^= 1;
		yield { ...slot, [field]: changed.toString("base64") };
	}
}

test("Argon2id gives the answer of RFC 9106, with associated data", async () => {
	const { promise, resolve } = Promise.withResolvers<Buffer>();
	argon2(
		"argon2id",
		{
			message: Buffer.alloc(32, 1),
			nonce: Buffer.alloc(16, 2),
			secret: Buffer.alloc(8, 3),
			associatedData: Buffer.alloc(12, 4),
			memory: 32,
			passes: 3,
			parallelism: 4,
			tagLength: 32,
		},
		(_, key) => resolve(key),
	);
	expect((await promise).toString("hex")).toBe(
		"0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659",
	);
});

test("recovery words are those of BIP39", () => {
	const vectors: [string, string][] = [
		["00".repeat(32), `${"abandon ".repeat(23)}art`],
		["ff".repeat(32), `${"zoo ".repeat(23)}vote`],
		[
			"f585c11aec520db57dd353c69554b21a89b20fb0650966fa0a9d6f74fd989d8f",
			"void come effort suffer camp survey warrior heavy shoot primary clutch crush open amazing screen patrol group space point ten exist slush involve unfold",
		],
	];
	for (const [entropy, words] of vectors)
		expect(entropyToMnemonic(Buffer.from(entropy, "hex"), wordlist)).toBe(words);
});

// Made with Python's `cryptography`. If these stop opening, so do the keyrings that people have.
test("slots made by another implementation open", async () => {
	const known = Buffer.from(Array.from({ length: 32 }, (_, at) => at));
	const password = {
		argon2id: { ...cheap, salt: "BwcHBwcHBwcHBwcHBwcHBw==" },
		salt: "CAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAg=",
		commitment: "x7M1VSSM0ahXZ7c1HgAOH5YlOrN3WV2tyHT5L8Bevc0=",
		wrapped: "wqjHT5haCnSIjWzrWhnlxp4N499aG2uOaGQkrJpN3BsKRczMyTuiTcT/S9wpjTSs",
	};
	// Typed with separate accents, as macOS may do it, and with a space after the name.
	const typed = {
		username: "Zoë ".normalize("NFD"),
		password: "Un café crème, sans sucre".normalize("NFD"),
	};
	expect(await openPasswordSlot(password, place, typed, cheap)).toEqual(known);
	const recovery = {
		salt: "CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk=",
		commitment: "iSjZem6w7AYKG6Hyc0H15hFfEC6WvBqT9XniEqortF8=",
		wrapped: "utG3hveP+ytjKRxbFq3APuPdIhWrmL4izOtWuKuUItkspjN/kldVaUqJrRUpA4RP",
	};
	const words =
		"void come effort suffer camp survey warrior heavy shoot primary clutch crush open amazing screen patrol group space point ten exist slush involve unfold";
	expect(openRecoverySlot(recovery, place, words)).toEqual(known);
});

test("a password slot opens only with its password, username and studio", async () => {
	const slot = await createPasswordSlot(master, place, login, cheap);
	const open = (changed: Partial<typeof login>, at = place) =>
		reason(() => openPasswordSlot(slot, at, { ...login, ...changed }, cheap));
	expect(await openPasswordSlot(slot, place, login, cheap)).toEqual(master);
	expect(await open({ password: "a sensible local passphrasE" })).toBe("wrong");
	expect(await open({ username: "eve" })).toBe("wrong");
	expect(await open({}, elsewhere)).toBe("damaged");
	expect(await open({}, { ...place, format: 2 })).toBe("damaged");
	const again = await createPasswordSlot(master, place, login, cheap);
	expect(new Set([slot.salt, again.salt, slot.wrapped, again.wrapped]).size).toBe(4);
});

test("a changed password slot does not open", async () => {
	const slot = await createPasswordSlot(master, place, login, cheap);
	const open = (changed: PasswordSlot) =>
		reason(() => openPasswordSlot(changed, place, login, cheap));
	for (const changed of flipped(slot, "salt")) expect(await open(changed)).toBe("wrong");
	for (const changed of flipped(slot, "commitment")) expect(await open(changed)).toBe("wrong");
	for (const changed of flipped(slot, "wrapped")) expect(await open(changed)).toBe("damaged");
	for (const argon2id of flipped(slot.argon2id, "salt"))
		expect(await open({ ...slot, argon2id })).toBe("wrong");
	// What another slot of the same studio wraps does not fit here.
	const recovery = createRecoverySlot(master, place, createRecoveryWords());
	expect(await open({ ...slot, ...recovery })).toBe("wrong");
});

test("a slot cannot choose its own Argon2id profile", async () => {
	const slot = await createPasswordSlot(master, place, login, cheap);
	// An attempt with this password would say "wrong", so "damaged" shows that none was made.
	const other = { ...login, password: "another local passphrase" };
	for (const change of [{ memory: 2 ** 32 - 1 }, { memory: 32 }, { passes: 2 }, { lanes: 1 }]) {
		const changed = { ...slot, argon2id: { ...slot.argon2id, ...change } };
		expect(await reason(() => openPasswordSlot(changed, place, other, cheap))).toBe("damaged");
	}
	expect(await reason(() => openPasswordSlot(slot, place, other))).toBe("damaged");
	expect(ownerProfile).toEqual({ memory: 262_144, passes: 3, lanes: 4 });
});

test("a recovery slot opens only with its words and studio", async () => {
	const words = createRecoveryWords();
	const slot = createRecoverySlot(master, place, words);
	const open = (text: string, at = place, changed = slot) =>
		reason(() => openRecoverySlot(changed, at, text));
	expect(openRecoverySlot(slot, place, words)).toEqual(master);
	expect(await open(createRecoveryWords())).toBe("wrong");
	expect(await open(words, elsewhere)).toBe("damaged");
	for (const changed of flipped(slot, "salt"))
		expect(await open(words, place, changed)).toBe("wrong");
	for (const changed of flipped(slot, "commitment"))
		expect(await open(words, place, changed)).toBe("wrong");
	for (const changed of flipped(slot, "wrapped"))
		expect(await open(words, place, changed)).toBe("damaged");
});

test("words can be typed as people copy them, and a slip is told apart from other words", async () => {
	const words = `${"zoo ".repeat(23)}vote`;
	const list = words.split(" ");
	const slot = createRecoverySlot(master, place, words);
	for (const copied of [
		`\n  ${words.toUpperCase()}\t\n`,
		list.join("\r\n\r\n"),
		list.map((word, at) => `${at + 1}. ${word}`).join("\n"),
		list.map((word, at) => `${at + 1})${word}`).join("   "),
		list.map((word, at) => `${at + 1}\t${word}`).join("\n"),
		list.join(", "),
	])
		expect(openRecoverySlot(slot, place, copied)).toEqual(master);
	for (const slip of [
		"",
		`${"zoo ".repeat(23)}zoo`,
		`${"zoo ".repeat(23)}vota`,
		"zoo ".repeat(23),
		`${words} zoo`,
		// Twelve words with a right checksum.
		`${"zoo ".repeat(11)}wrong`,
	])
		expect(await reason(() => openRecoverySlot(slot, place, slip))).toBe("mistyped");
	expect(await reason(() => openRecoverySlot(slot, place, `${"abandon ".repeat(23)}art`))).toBe(
		"wrong",
	);
});
