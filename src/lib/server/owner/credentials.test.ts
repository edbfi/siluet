import { expect, test } from "bun:test";
import { commonPasswords } from "./common-passwords";
import { requireGoodPassword } from "./credentials";

const refusal = (password: string, username: string | null = "ada") => {
	try {
		requireGoodPassword(password, username);
	} catch (error) {
		return (error as Error).message;
	}
};

test("length counts characters and bytes after normalization", () => {
	expect(refusal("fourteen chars")).toContain("at least 15");
	expect(refusal("fifteen charact")).toBeUndefined();
	// 14 characters, typed as 15 code points.
	expect(refusal("fourteen charé".normalize("NFD"))).toContain("at least 15");
	// 1024 bytes, typed as 1536.
	const accents = "éèêëàâäôöûüîïçñá".repeat(32);
	expect(refusal(accents.normalize("NFD"))).toBeUndefined();
	expect(refusal(`${accents}.`)).toContain("at most 1024");
});

test("passwords that are guessed first are refused", () => {
	expect(commonPasswords.size).toBe(327);
	for (const password of [
		"QwertyuiopASDFGH",
		"stairwaytoheaven",
		"aaaaaaaaaaaaaaa",
		"abcabcabcabcabcab",
		"PasswordpassWord",
	])
		expect(refusal(password)).toContain("easy to guess");
	expect(refusal("correct horse battery staple")).toBeUndefined();
});

test("a password that is only the username is refused", () => {
	const name = "Ada Lovelace-Byron";
	expect(refusal(name.toLowerCase(), name)).toContain("username");
	expect(refusal(`${name} ${name}`, ` ${name} `)).toContain("username");
	expect(refusal(`${name} likes tea`, name)).toBeUndefined();
	expect(refusal(name, null)).toBeUndefined();
	expect(refusal(name, "")).toBeUndefined();
});
