import { mock, test } from "bun:test";
import * as files from "node:fs/promises";

// `claim.test.ts` runs this in a process of its own. It claims a directory, and the process is killed
// just before the file operation with the number CRASH_AT.

const { CRASH_AT = "", CRASH_DIR = "" } = process.env;
const real = { ...files };
let step = 0;
const counted =
	<A extends unknown[], R>(work: (...args: A) => Promise<R>) =>
	async (...args: A) => {
		if (++step === Number(CRASH_AT)) process.kill(process.pid, "SIGKILL");
		return work(...args);
	};
mock.module("node:fs/promises", () => ({
	...real,
	mkdir: counted(real.mkdir as (...args: unknown[]) => Promise<unknown>),
	open: counted(real.open as (...args: unknown[]) => Promise<unknown>),
	rename: counted(real.rename as (...args: unknown[]) => Promise<unknown>),
	rm: counted(real.rm as (...args: unknown[]) => Promise<unknown>),
	writeFile: counted(real.writeFile as (...args: unknown[]) => Promise<unknown>),
}));

test("claim a directory", async () => {
	const { claimDirectory } = await import("./claim");
	const { sql } = await import("drizzle-orm");
	await claimDirectory(
		{ id: "studio", path: CRASH_DIR },
		{ username: "ada", password: "a sensible local passphrase" },
		(tx) =>
			tx.run(sql`INSERT INTO owner (singleton, username, created_at, keyring_revision)
				VALUES (1, 'ada', 0, 1)`),
		{ memory: 64, passes: 1, lanes: 4 },
	);
});
