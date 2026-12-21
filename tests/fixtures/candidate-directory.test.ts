import { expect, test } from "bun:test";
import { chmod, mkdir, realpath, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { candidateDirectory, candidateRoot } from "./candidate-directory";
import { createOwnerDirectory } from "./owner-directory";

for (const candidate of ["seedance", "pair"] as const)
	test(`${candidate} requires its own existing private fixture folders`, async () => {
		const other = candidate === "pair" ? "seedance" : "pair";
		const root = await realpath(candidateRoot);
		const home = await createOwnerDirectory(`siluet-${candidate}-`);
		const directory = join(home, "studio");
		const check = () => candidateDirectory(directory, root, candidate);
		try {
			await expect(check()).rejects.toThrow();
			await mkdir(directory, { mode: 0o700 });
			expect(await check()).toBe(await realpath(directory));
			await expect(candidateDirectory(directory, root, other)).rejects.toThrow(
				`Expected a disposable ${other} fixture directory`,
			);
			await chmod(directory, 0o750);
			await expect(check()).rejects.toThrow(`Expected private ${candidate} fixture folders`);
			await rm(directory, { recursive: true });
			await symlink(home, directory);
			await expect(check()).rejects.toThrow(`Expected private ${candidate} fixture folders`);
		} finally {
			await rm(home, { recursive: true, force: true });
		}
	});
