import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRecoveryWords, SlotError } from "../crypto/slot";
import {
	changePassword,
	changeRecoveryWords,
	createKeyring,
	type Keyring,
	keyringFile,
	openKeyring,
	readKeyring,
} from "./keyring";
import { DirectoryError } from "./private-directory";

const profile = { memory: 64, passes: 1, lanes: 4 };
const login = { username: "ada", password: "a sensible local passphrase" };
const newLogin = { username: "ada", password: "another local passphrase" };
const master = randomBytes(32);

let directory: string;
let path: string;
beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), "siluet-keyring-"));
	path = join(directory, keyringFile);
});
afterEach(() => rm(directory, { recursive: true, force: true }));

const create = () => createKeyring(directory, "studio", master, login, profile);
const read = async () => {
	const keyring = await readKeyring(directory, "studio");
	if (!keyring) throw new Error("There is no keyring.");
	return keyring;
};
const opens = (keyring: Keyring, secret: Parameters<typeof openKeyring>[1]) =>
	openKeyring(keyring, secret, profile).then(
		(key) => key.equals(master),
		(error) => {
			if (error instanceof SlotError && error.reason === "wrong") return false;
			throw error;
		},
	);
/** The message of a DirectoryError. Any other error fails the test. */
const refusal = async (work: Promise<unknown>) => {
	const error = await work.then(
		() => null,
		(error: unknown) => error,
	);
	expect(error).toBeInstanceOf(DirectoryError);
	return (error as DirectoryError).message;
};
/** Write a changed keyring with a checksum that fits it, as someone who tampers would. */
async function tamper(change: (keyring: Record<string, unknown>) => object) {
	const { checksum: _, ...rest } = JSON.parse(await readFile(path, "utf8"));
	const changed = change(rest);
	const checksum = createHash("sha256").update(JSON.stringify(changed)).digest("hex");
	await writeFile(path, `${JSON.stringify({ ...changed, checksum }, null, "\t")}\n`);
}

test("claim, a recovery key, a new password and recovery", async () => {
	expect(await readKeyring(directory, "studio")).toBeNull();
	const first = await create();
	expect(await read()).toEqual(first);
	expect((await stat(path)).mode & 0o777).toBe(0o600);
	expect(await opens(first, { words: createRecoveryWords() })).toBe(false);

	const words = createRecoveryWords();
	const second = await changeRecoveryWords(directory, first, master, words);
	const third = await changePassword(directory, second, master, newLogin, profile);
	expect(await read()).toEqual(third);
	expect([first, second, third].map(({ revision }) => revision)).toEqual([1, 2, 3]);
	expect(await opens(third, newLogin)).toBe(true);
	expect(await opens(third, login)).toBe(false);
	expect(await opens(third, { words })).toBe(true);
	expect(await readdir(directory)).toEqual([keyringFile]);
	const text = await readFile(path, "utf8");
	for (const secret of ["ada", newLogin.password, master.toString("base64"), words.split(" ")[0]])
		expect(text).not.toContain(`"${secret}"`);
});

test("a keyring that was not read is never replaced", async () => {
	const first = await create();
	expect(await refusal(create())).toContain("has changed");
	const second = await changePassword(directory, first, master, newLogin, profile);
	expect(await refusal(changePassword(directory, first, master, login, profile))).toContain(
		"has changed",
	);
	expect(await read()).toEqual(second);
	// Of two changes at once, only one is made.
	const both = await Promise.allSettled([
		changePassword(directory, second, master, login, profile),
		changeRecoveryWords(directory, second, master, createRecoveryWords()),
	]);
	expect(both.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
	expect((await read()).revision).toBe(3);
	await rm(path);
	expect(await refusal(changePassword(directory, second, master, login, profile))).toContain(
		"has changed",
	);
	expect(await readdir(directory)).toEqual([]);
});

test("every changed byte is reported as damage", async () => {
	await changeRecoveryWords(directory, await create(), master, createRecoveryWords());
	const bytes = await readFile(path);
	for (let at = 0; at < bytes.length; at++) {
		const changed = Buffer.from(bytes);
		changed[at] ^= 1;
		await writeFile(path, changed);
		expect(await refusal(read())).toContain("is damaged");
	}
	for (const text of ["", "null", "[]", "{}", bytes.subarray(0, -1), Buffer.alloc(9000, " ")]) {
		await writeFile(path, text);
		expect(await refusal(read())).toContain("is damaged");
	}
});

test("a tampered keyring is refused, or its slots do not open", async () => {
	const words = createRecoveryWords();
	const keyring = await changeRecoveryWords(directory, await create(), master, words);
	const { password, recovery } = keyring.slots;
	const original = await readFile(path);
	const after = async (change: Parameters<typeof tamper>[0]) => {
		await writeFile(path, original);
		await tamper(change);
		return read();
	};
	expect(await refusal(after((rest) => ({ ...rest, format: 2 })))).toContain("Another version");
	expect(await refusal(after((rest) => ({ ...rest, installation: "other" })))).toContain(
		"another studio",
	);
	for (const change of [
		{ revision: 0 },
		{ revision: "1" },
		{ extra: 1 },
		{ slots: { password: recovery, recovery: password } },
		{ slots: { password: null, recovery } },
		{ slots: { password, recovery: { ...recovery, salt: "AAAA" } } },
		{ slots: { password: { ...password, argon2id: { ...profile } }, recovery } },
	])
		expect(await refusal(after((rest) => ({ ...rest, ...change })))).toContain("is damaged");
	const costly = await after((rest) => ({
		...rest,
		slots: { password: { ...password, argon2id: { ...password.argon2id, passes: 9 } }, recovery },
	}));
	await expect(openKeyring(costly, login, profile)).rejects.toMatchObject({ reason: "damaged" });
	expect(await opens(costly, { words })).toBe(true);
});

test("only a private regular file is read", async () => {
	await create();
	await chmod(path, 0o640);
	expect(await refusal(read())).toContain("chmod 600");
	await chmod(path, 0o600);
	const kept = join(directory, "kept");
	await writeFile(kept, await readFile(path), { mode: 0o600 });
	await rm(path);
	await symlink(kept, path);
	expect(await refusal(read())).toContain("could not read");
	await rm(path);
	expect(Bun.spawnSync(["mkfifo", "-m", "600", path]).exitCode).toBe(0);
	expect(await refusal(read())).toContain("must be private");
});

test("a new keyring that cannot be written or opened leaves the old one", async () => {
	const keyring = await create();
	const before = await readFile(path);
	// A key that no slot can hold stands for a write that went wrong.
	expect(
		await refusal(changePassword(directory, keyring, randomBytes(31), newLogin, profile)),
	).toContain("left it as it was");
	if (process.getuid?.() !== 0) {
		await chmod(directory, 0o500);
		expect(await refusal(changePassword(directory, keyring, master, newLogin, profile))).toContain(
			"left it as it was",
		);
		await chmod(directory, 0o700);
	}
	expect(await readFile(path)).toEqual(before);
	expect(await readdir(directory)).toEqual([keyringFile]);
});

test("a crash at any step leaves the old or the new keyring whole", async () => {
	const fixture = join(import.meta.dir, "keyring-crash.fixture.ts");
	const outcomes: string[] = [];
	for (let step = 1; ; step++) {
		await rm(path, { force: true });
		await create();
		const child = Bun.spawn([process.execPath, "test", fixture], {
			env: {
				...process.env,
				CRASH_AT: String(step),
				CRASH_DIR: directory,
				CRASH_FROM: login.password,
				CRASH_TO: newLogin.password,
			},
			stdout: "ignore",
			stderr: "pipe",
		});
		const [code, output] = await Promise.all([child.exited, new Response(child.stderr).text()]);
		const keyring = await read();
		const changed = await opens(keyring, newLogin);
		expect(await opens(keyring, login)).toBe(!changed);
		expect(keyring.revision).toBe(changed ? 2 : 1);
		expect(await readdir(directory)).toEqual([keyringFile]);
		if (child.signalCode !== "SIGKILL") {
			expect(code, output).toBe(0);
			expect(changed).toBe(true);
			break;
		}
		outcomes.push(changed ? "new" : "old");
	}
	// Two in the write, reading it back, comparing, the rename, then the clean-up and the sync.
	expect(outcomes).toEqual(["old", "old", "old", "old", "old", "new", "new"]);
});
