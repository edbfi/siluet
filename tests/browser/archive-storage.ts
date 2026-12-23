import { Database } from "bun:sqlite";
import { lstat, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";

type Storage = typeof import("../../src/lib/server/db/installation");

export async function snapshot(directory: string) {
	const entries = [];
	for (const name of [".", ...(await readdir(directory, { recursive: true })).sort()]) {
		const path = join(directory, name);
		const info = await lstat(path, { bigint: true });
		const digest = info.isFile()
			? new Bun.CryptoHasher("sha256").update(await readFile(path)).digest("hex")
			: null;
		entries.push([name, info.ino, info.mode, info.ctimeNs, digest]);
	}
	return entries;
}

export const storage = async (archive: string): Promise<Storage> =>
	import(join(archive, "src/lib/server/db/installation.ts"));

/**
 * Each build must refuse its marker before the recovery lock and leave every file alone.
 * `accepted` shows that a build reads markers in this directory at all: it gets as far as the lock.
 */
export async function expectMarkersRefused(
	directory: string,
	cases: readonly (readonly [marker: string, build: Storage, message?: string])[],
	accepted?: readonly [marker: string, build: Storage],
) {
	const path = join(directory, "installation.id");
	const original = await readFile(path, "utf8");
	// If startup or recovery tries the lock, it will report a lock error instead.
	const lock = new Database(join(directory, "owner-recovery.sqlite"), {
		readwrite: true,
		create: false,
	});
	try {
		lock.exec("BEGIN EXCLUSIVE");
		for (const [marker, build, message] of cases) {
			await writeFile(path, marker);
			const before = await snapshot(directory);
			for (const mode of ["startup", "recovery"] as const)
				await expect(build.openInstallation(directory, mode)).rejects.toThrow(
					message ?? "Studio storage could not be verified",
				);
			expect(await snapshot(directory)).toEqual(before);
		}
		if (accepted) {
			await writeFile(path, accepted[0]);
			await expect(accepted[1].openInstallation(directory, "startup")).rejects.toThrow(
				"Studio installation is in use.",
			);
			await expect(accepted[1].openInstallation(directory, "recovery")).rejects.toThrow(
				"Studio recovery lock unavailable.",
			);
		}
	} finally {
		lock.close();
	}
	await writeFile(path, original);
}
