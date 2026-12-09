import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { createDevelopmentInstallation } from "../fixtures/db/development-installation";
import { createOwnerDirectory } from "../fixtures/owner-directory";

for (const version of [undefined, "v3"] as const)
	test(`the built studio refuses a ${version ?? "bare-UUID"} development database before announcing setup or listening`, async () => {
		const directory = await createOwnerDirectory();
		try {
			await createDevelopmentInstallation(directory, version);
			const child = Bun.spawn([process.execPath, "scripts/start.ts"], {
				env: { ...process.env, SILUET_DATA_DIR: directory, SILUET_SERVER_PORT: "0" },
				stdout: "pipe",
				stderr: "pipe",
			});
			const [code, output, error] = await Promise.all([
				child.exited,
				new Response(child.stdout).text(),
				new Response(child.stderr).text(),
			]);
			expect(code).toBe(1);
			expect(error).toContain(
				"This installation uses the old development schema. Keep its directory as a backup and choose a new empty directory to recreate the studio.",
			);
			expect(output).not.toMatch(/Listening on|Setup URL:|Claim token:/);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
