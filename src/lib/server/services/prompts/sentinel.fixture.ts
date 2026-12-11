import { expect, spyOn } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import type { Installation } from "../../db/installation";
import { readPromptStorageIn } from "../../db/prompt-storage";
import { createClaimAdmission, promptClaims } from "./claims";
import { promptPrivacy } from "./privacy";
import { createPromptStore } from "./store";

const absent = (error: unknown) =>
	error instanceof Error && "code" in error && error.code === "ENOENT";
/** A folder's entries; only an absent folder reads as empty, so a scan never skips one silently. */
const entriesOf = (at: string) =>
	readdir(at, { withFileTypes: true }).catch((error: unknown) => {
		if (absent(error)) return [];
		throw error;
	});

/** Every regular file under `root`, by path relative to it. */
async function filesUnder(root: string, at = root): Promise<Map<string, Buffer>> {
	const found = new Map<string, Buffer>();
	for (const entry of await entriesOf(at)) {
		const path = join(at, entry.name);
		if (entry.isDirectory())
			for (const [name, bytes] of await filesUnder(root, path)) found.set(name, bytes);
		else if (entry.isFile()) found.set(relative(root, path), await readFile(path));
	}
	return found;
}

/**
 * A prompt store for one seam's tests, with raw-byte scans for planted markers
 * (SPEC-stored-prompts "Acceptance", Sentinel bytes).
 */
export function sentinelPrompts(installation: Pick<Installation, "use" | "directory">) {
	const lines: string[] = [];
	const store = createPromptStore(installation, { log: (line) => lines.push(line) });
	const admission = createClaimAdmission();
	const claims = promptClaims(admission, store, (line) => lines.push(line));
	const privacy = promptPrivacy(installation, store);
	const console = ["log", "info", "warn", "error", "debug"] as const;
	const printed: string[] = [];
	const spies = console.map((method) =>
		spyOn(globalThis.console, method).mockImplementation((...args: unknown[]) => {
			printed.push(args.map(String).join(" "));
		}),
	);
	/** Which files under the data directory, and any extra scratch folder, hold `marker`. */
	async function holders(marker: string, extra: readonly string[] = []) {
		const names: string[] = [];
		for (const root of [installation.directory, ...extra])
			for (const [name, bytes] of await filesUnder(root))
				if (bytes.includes(marker)) names.push(root === installation.directory ? name : `+${name}`);
		return names.sort();
	}
	return {
		store,
		claims,
		admission,
		lines,
		printed,
		/** Drain queued saves, so the scans see every write. */
		settle: () => store.status(),
		/** With storing on: each marker is in `prompts/` and in nothing else Siluet keeps. */
		async expectOnlyInPrompts(markers: readonly string[], extra: readonly string[] = []) {
			await store.status();
			for (const marker of markers) {
				const found = await holders(marker, extra);
				expect({ marker, inPrompts: found.some((name) => name.startsWith("prompts/")) }).toEqual({
					marker,
					inPrompts: true,
				});
				expect({ marker, elsewhere: found.filter((name) => !name.startsWith("prompts/")) }).toEqual(
					{ marker, elsewhere: [] },
				);
			}
		},
		/** After a confirmed turn-off: no marker anywhere, and `prompts/` holds no file. */
		async turnOffAndExpectNone(markers: readonly string[], extra: readonly string[] = []) {
			const { revision } = await installation.use((db) => readPromptStorageIn(db));
			expect(
				await privacy.set({ enabled: false, expectedRevision: revision, confirm: true }),
			).toMatchObject({ status: 200 });
			await this.expectNone(markers, extra);
		},
		async expectNone(markers: readonly string[], extra: readonly string[] = []) {
			await store.status();
			for (const marker of markers)
				expect({ marker, found: await holders(marker, extra) }).toEqual({
					marker,
					found: [],
				});
			expect((await entriesOf(store.folder)).map(({ name }) => name)).toEqual([]);
		},
		/** Nothing printed carries a marker, and every store line is a fixed one. */
		expectQuiet(markers: readonly string[]) {
			for (const marker of markers) {
				expect(printed.filter((line) => line.includes(marker))).toEqual([]);
				expect(lines.filter((line) => line.includes(marker))).toEqual([]);
			}
		},
		privacy,
		async close() {
			for (const spy of spies) spy.mockRestore();
			await admission.close();
			await store.close();
		},
	};
}
export type SentinelPrompts = ReturnType<typeof sentinelPrompts>;
