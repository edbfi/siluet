import { mock, test } from "bun:test";
import * as files from "node:fs/promises";

// `keyring.test.ts` runs this in a process of its own. It changes a password, and the process is
// killed just before the file operation with the number CRASH_AT, or halfway through a write.

const { CRASH_AT = "", CRASH_DIR = "", CRASH_FROM = "", CRASH_TO = "" } = process.env;
const real = { ...files };
let armed = false;
let step = 0;
const crash = () => process.kill(process.pid, "SIGKILL");
const due = () => armed && ++step === Number(CRASH_AT);

mock.module("node:fs/promises", () => ({
	...real,
	open: async (...args: Parameters<typeof files.open>) => {
		if (due()) crash();
		return real.open(...args);
	},
	rename: async (...args: Parameters<typeof files.rename>) => {
		if (due()) crash();
		return real.rename(...args);
	},
	rm: async (...args: Parameters<typeof files.rm>) => {
		if (due()) crash();
		return real.rm(...args);
	},
	writeFile: async (path: string, text: string, options: { mode: number }) => {
		if (due()) crash();
		if (due()) {
			await real.writeFile(path, text.slice(0, text.length / 2), options);
			crash();
		}
		return real.writeFile(path, text, options);
	},
}));

test("change the password", async () => {
	const { changePassword, openKeyring, readKeyring } = await import("./keyring");
	const profile = { memory: 64, passes: 1, lanes: 4 };
	const keyring = await readKeyring(CRASH_DIR, "studio");
	if (!keyring) throw new Error("There is no keyring.");
	const master = await openKeyring(keyring, { username: "ada", password: CRASH_FROM }, profile);
	armed = true;
	await changePassword(
		CRASH_DIR,
		keyring,
		master,
		{ username: "ada", password: CRASH_TO },
		profile,
	);
});
