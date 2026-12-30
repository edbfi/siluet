import { afterEach, beforeEach, expect, test } from "bun:test";
import { readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createOwnerAccess } from "../src/lib/server/owner/access";
import { openStorage } from "../src/lib/server/storage/storage";
import { createOwnerDirectory } from "../tests/fixtures/owner-directory";

const before = "the first long passphrase";
const after = "the second long passphrase";
let directory: string;
beforeEach(async () => {
	directory = await createOwnerDirectory();
});
afterEach(() => rm(directory, { recursive: true, force: true }));

async function withAccess<T>(work: (access: ReturnType<typeof createOwnerAccess>) => Promise<T>) {
	const storage = await openStorage(directory);
	try {
		return await work(createOwnerAccess(storage));
	} finally {
		await storage.close();
	}
}
const setUp = () =>
	withAccess((access) => access.claim(access.createClaimToken(), "ada", before, "key"));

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
			while (!output.includes(prompt) && Date.now() < deadline) await Bun.sleep(10);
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
	await withAccess(async () => {
		const running = recover();
		expect(await running.finish()).toBe(1);
		expect(running.output()).toContain("already running");
		expect(running.output()).not.toContain("New password");
	});
});

test("a cancelled, mismatched or short password changes nothing", async () => {
	await setUp();
	const cancelled = recover();
	await cancelled.type("New password:", "half\u0003");
	expect(await cancelled.finish()).toBe(1);
	const mismatched = recover();
	await mismatched.type("New password:", `${after}\r`);
	await mismatched.type("Confirm password:", `${before}\r`);
	expect(await mismatched.finish()).toBe(1);
	expect(mismatched.output()).toContain("did not match");
	const short = recover();
	await short.type("New password:", "short\r");
	await short.type("Confirm password:", "short\r");
	expect(await short.finish()).toBe(1);
	expect(short.output()).toContain("at least 15 characters");
	await withAccess(async (access) => {
		expect((await access.signIn("ada", before, "other")).kind).toBe("session");
	});
}, 30_000);

test.each(["present", "missing", "empty", "restored"])(
	"recovery restores access (key file: %s)",
	async (state) => {
		const file = join(directory, "studio.key");
		const lost = state === "missing" || state === "empty";
		await setUp();
		const key = await Bun.file(file).bytes();
		if (state === "empty") await writeFile(file, "");
		else if (state !== "present") await rm(file);
		const recovery = recover();
		await recovery.type("New password:", `${after}\r`);
		if (state === "restored") await writeFile(file, key, { mode: 0o600 });
		await recovery.type("Confirm password:", `${after}\r`);
		expect(await recovery.finish()).toBe(0);
		expect(recovery.output()).toContain("Access restored");
		for (const text of [
			"missing or empty, so connect your providers and the prompt enhancer again",
			"Save now for jobs marked Not saved",
		])
			expect(recovery.output().includes(text)).toBe(lost);
		expect(recovery.output()).not.toContain(after);
		expect(Buffer.from(key).equals(await Bun.file(file).bytes())).toBe(!lost);
		await withAccess(async (access) => {
			expect(await access.resume("key", undefined)).toBeNull();
			await expect(access.signIn("ada", before, "key")).rejects.toThrow("password");
			expect((await access.signIn("ada", after, "key")).kind).toBe("session");
		});
	},
	30_000,
);
