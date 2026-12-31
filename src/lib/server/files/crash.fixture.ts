import { mock, test } from "bun:test";
import * as files from "node:fs/promises";

// `crash.test.ts` runs this in a process of its own. It takes a file from the page, or saves a
// result, and is killed just before the operation with the number CRASH_AT. It counts opening, each
// write, renaming and deleting. Reading, flushing and closing change nothing that a kill could show.

const { CRASH_AT = "", CRASH_DIR = "", CRASH_FILE = "", CRASH_CLOCK = "" } = process.env;
const { CRASH_ATTACHMENT } = process.env;
const real = { ...files };
let armed = false;
let step = 0;
function count() {
	if (armed && ++step === Number(CRASH_AT)) process.kill(process.pid, "SIGKILL");
}

mock.module("node:fs/promises", () => ({
	...real,
	open: async (...args: Parameters<typeof files.open>) => {
		count();
		const handle = await real.open(...args);
		const write = handle.write.bind(handle) as (bytes: Uint8Array, offset: number) => unknown;
		return Object.assign(handle, {
			write(bytes: Uint8Array, offset: number) {
				count();
				return write(bytes, offset);
			},
		});
	},
	rename: async (...args: Parameters<typeof files.rename>) => {
		count();
		return real.rename(...args);
	},
	rm: async (...args: Parameters<typeof files.rm>) => {
		count();
		return real.rm(...args);
	},
}));

test("take or save a file", async () => {
	const { publish, scriptedProvider, testStudio } = await import(
		"../../../../tests/fixtures/studio"
	);
	const { finished } = await import("../../../../tests/fixtures/jobs");
	const bytes = await real.readFile(CRASH_FILE);
	const provider = scriptedProvider();
	provider.tasks.set("task-1", finished(["https://files.example.com/result"]));
	using _ = publish("/result", () => new Response(bytes));
	// Left open, since closing it would add steps that belong to no file.
	const studio = await testStudio(provider, { directory: CRASH_DIR, at: Number(CRASH_CLOCK) });
	armed = true;
	if (CRASH_ATTACHMENT) await studio.attach(CRASH_ATTACHMENT, bytes);
	else await studio.after(2000);
	armed = false;
	await studio.close();
});
