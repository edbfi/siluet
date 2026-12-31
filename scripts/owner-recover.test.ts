import { afterEach, beforeEach, expect, test } from "bun:test";
import { readdir, rm } from "node:fs/promises";
import { ownerProfile } from "../src/lib/server/crypto/slot";
import { password as before, type TestDoor, testDoor } from "../tests/fixtures/door";
import { createOwnerDirectory } from "../tests/fixtures/owner-directory";

const after = "the second long passphrase";
let directory: string;
beforeEach(async () => {
	directory = await createOwnerDirectory();
});
afterEach(() => rm(directory, { recursive: true, force: true }));

/** The studio in the directory, as Siluet itself opens it. */
async function withDoor<T>(work: (test: TestDoor) => Promise<T>) {
	const test = await testDoor({ directory, profile: ownerProfile });
	try {
		return await work(test);
	} finally {
		await test.door.close();
	}
}
/** Claim the studio, and answer its recovery key. */
const setUp = () => withDoor(async (test) => (await test.setUp()).words);

/** Recovery in a terminal of its own. */
function recover() {
	let output = "";
	const terminal = new Bun.Terminal({
		cols: 200,
		rows: 30,
		data: (_terminal, bytes) => {
			output += Buffer.from(bytes).toString();
		},
	});
	const flags = terminal.localFlags;
	const child = Bun.spawn([process.execPath, "run", "owner:recover"], {
		terminal,
		env: { ...process.env, SILUET_DATA_DIR: directory },
	});
	return {
		output: () => output,
		async type(prompt: string, text: string) {
			const deadline = Date.now() + 10_000;
			while (!output.includes(prompt) && child.exitCode === null && Date.now() < deadline)
				await Bun.sleep(10);
			expect(output).toContain(prompt);
			terminal.write(text);
		},
		async finish() {
			const code = await child.exited;
			// Typed text is visible again.
			expect(terminal.localFlags).toBe(flags);
			await Bun.sleep(20);
			terminal.close();
			return code;
		},
	};
}

test("recovery needs a terminal, and looks at nothing without one", async () => {
	const child = Bun.spawnSync([process.execPath, "run", "owner:recover"], {
		stdin: Buffer.from("unused"),
		env: { ...process.env, SILUET_DATA_DIR: directory },
	});
	expect(child.exitCode).toBe(1);
	expect(child.stderr.toString()).toContain("interactive terminal");
	expect(await readdir(directory)).toEqual([]);
});

test("recovery stops with a plain reason while Siluet runs, or without a studio", async () => {
	const empty = recover();
	expect(await empty.finish()).toBe(1);
	expect(empty.output()).toContain("There is no Siluet studio in");
	await setUp();
	await withDoor(async () => {
		const running = recover();
		expect(await running.finish()).toBe(1);
		expect(running.output()).toContain("already running");
		expect(running.output()).not.toContain("Type 1");
	});
});

test("the recovery key sets a new password, and a mistake before that changes nothing", async () => {
	const words = await setUp();
	const cancelled = recover();
	await cancelled.type("Type 1 or 2", "1\r");
	await cancelled.type("all 24 words:", "half\u0003");
	expect(await cancelled.finish()).toBe(1);
	const mismatched = recover();
	await mismatched.type("Type 1 or 2", "1\r");
	await mismatched.type("all 24 words:", `${words}\r`);
	await mismatched.type("New password:", `${after}\r`);
	await mismatched.type("Confirm password:", `${before}\r`);
	expect(await mismatched.finish()).toBe(1);
	expect(mismatched.output()).toContain("did not match");
	await withDoor(async (test) => {
		await test.signIn();
	});

	const recovery = recover();
	await recovery.type("Type 1 or 2", "1\r");
	// Copied as a numbered list.
	const list = words.split(" ").map((word, at) => `${at + 1}. ${word}`);
	await recovery.type("all 24 words:", `${list.join("\r")}\r`);
	await recovery.type("New password:", `${after}\r`);
	await recovery.type("Confirm password:", `${after}\r`);
	expect(await recovery.finish()).toBe(0);
	expect(recovery.output()).toContain("Your username is ada.");
	expect(recovery.output()).toContain("Password changed");
	// Some of the words also stand in what the command itself says, but never with their number.
	for (const typed of [after, ...list]) expect(recovery.output()).not.toContain(typed);
	await withDoor(async (test) => {
		await expect(test.signIn()).rejects.toThrow("password");
		expect((await test.door.signIn("ada", after, "key")).kind).toBe("session");
	});
}, 30_000);

test("turning off two-step sign-in needs the password", async () => {
	await setUp();
	const wrong = recover();
	await wrong.type("Type 1 or 2", "2\r");
	await wrong.type("Username, or only Enter", "ada\r");
	await wrong.type("Password:", `${after}\r`);
	expect(await wrong.finish()).toBe(1);
	expect(wrong.output()).toContain("Check your username and password.");
	const right = recover();
	await right.type("Type 1 or 2", "2\r");
	await right.type("Username, or only Enter", "ada\r");
	await right.type("Password:", `${before}\r`);
	expect(await right.finish()).toBe(0);
	expect(right.output()).toContain("Two-step sign-in is off");
}, 30_000);
