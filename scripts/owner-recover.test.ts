import { afterEach, beforeEach, expect, test } from "bun:test";
import { readdir, rm } from "node:fs/promises";
import { ownerProfile } from "../src/lib/server/crypto/slot";
import { password as before, type TestDoor, testDoor } from "../tests/fixtures/door";
import { createOwnerDirectory } from "../tests/fixtures/owner-directory";

const other = "the second long passphrase";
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
		expect(running.output()).not.toContain("Username, or only Enter");
	});
});

test("two-step sign-in is turned off with the password or the recovery key, and nothing else", async () => {
	const words = await setUp();
	const cancelled = recover();
	await cancelled.type("Username, or only Enter", "\r");
	await cancelled.type("all 24 words:", "half\u0003");
	expect(await cancelled.finish()).toBe(1);
	const wrong = recover();
	await wrong.type("Username, or only Enter", "ada\r");
	await wrong.type("Password:", `${other}\r`);
	expect(await wrong.finish()).toBe(1);
	expect(wrong.output()).toContain("Check your username and password.");
	const right = recover();
	await right.type("Username, or only Enter", "ada\r");
	await right.type("Password:", `${before}\r`);
	expect(await right.finish()).toBe(0);
	expect(right.output()).toContain("Two-step sign-in is off");

	const recovery = recover();
	await recovery.type("Username, or only Enter", "\r");
	// Copied as a numbered list.
	const list = words.split(" ").map((word, at) => `${at + 1}. ${word}`);
	await recovery.type("all 24 words:", `${list.join("\r")}\r`);
	expect(await recovery.finish()).toBe(0);
	expect(recovery.output()).toContain("Two-step sign-in is off");
	for (const typed of [before, ...list]) expect(recovery.output()).not.toContain(typed);
}, 30_000);
