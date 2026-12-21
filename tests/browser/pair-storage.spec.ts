import { Database } from "bun:sqlite";
import { chmod, lstat, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { startProviderFixtures } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { claimOwner } from "./owner-session";
import { test } from "./studio-test";
import { pairBuild } from "./wide-qualification";

test.skip(!process.env.SILUET_PAIR_CANDIDATE, "Requires both guarded HappyWan builds");
test.skip(
	({ browserName }) => browserName !== "chromium",
	"Storage isolation is independent of playback",
);

async function snapshot(directory: string) {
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

const storage = async (
	archive: string,
): Promise<typeof import("../../src/lib/server/db/installation")> =>
	import(join(archive, "src/lib/server/db/installation.ts"));

test("pair storage never creates the studio or resumes first setup from a stale lock", async () => {
	const { pair } = await pairBuild();
	const { openInstallation } = await storage(pair);
	const { preparePrivateDirectory }: typeof import("../../src/lib/server/db/private-directory") =
		await import(join(pair, "src/lib/server/db/private-directory.ts"));
	const home = await createOwnerDirectory("siluet-pair-");
	const directory = join(home, "studio");
	try {
		await expect(openInstallation(directory)).rejects.toThrow();
		expect(await readdir(home)).toEqual([]);
		const target = join(home, "sibling");
		await mkdir(target, { mode: 0o700 });
		await symlink(target, directory);
		await expect(preparePrivateDirectory(directory, true)).rejects.toThrow(
			"Expected private pair fixture folders",
		);
		await rm(directory);
		await mkdir(directory, { mode: 0o700 });
		await chmod(home, 0o750);
		await expect(preparePrivateDirectory(directory)).rejects.toThrow(
			"Expected private pair fixture folders",
		);
		await chmod(home, 0o700);
		await writeFile(join(directory, "owner-recovery.sqlite"), "", { mode: 0o600 });
		const before = await snapshot(directory);
		await expect(openInstallation(directory)).rejects.toThrow(
			"Studio storage could not be verified",
		);
		expect(await snapshot(directory)).toEqual(before);
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});

for (const version of ["p15", "v15"])
	test(`claimed ${version} refuses the opposite build before the recovery lock`, async ({
		page,
	}) => {
		const { single, pair } = await pairBuild();
		const [own, other] = version === "p15" ? [pair, single] : [single, pair];
		const home = await createOwnerDirectory("siluet-pair-");
		const directory = join(home, "studio");
		const provider = startProviderFixtures();
		try {
			await mkdir(directory, { mode: 0o700 });
			const studio = await startStudio(directory, "0", false, provider.env, own);
			try {
				await claimOwner(page, studio, crypto.randomUUID());
				await page.goto("about:blank");
			} finally {
				await studio.stop();
			}
			const marker = await readFile(join(directory, "installation.id"), "utf8");
			expect(marker).toMatch(new RegExp(`^${version}\\n`));
			const original = await storage(own);
			const foreign = await storage(other);
			const recovery = await original.openInstallation(directory, "recovery");
			try {
				expect(recovery.id).toBe(marker.slice(4));
			} finally {
				await recovery.close();
			}

			// If startup or recovery tries the lock, it will report "in use" instead.
			const lock = new Database(join(directory, "owner-recovery.sqlite"), {
				readwrite: true,
				create: false,
			});
			try {
				lock.exec("BEGIN EXCLUSIVE");
				const before = await snapshot(directory);
				const refusal = "Studio storage could not be verified.";
				await expect(foreign.openInstallation(directory, "recovery")).rejects.toThrow(refusal);
				const server = Bun.spawn([process.execPath, join(other, "scripts/start.ts"), "--serve"], {
					env: {
						...process.env,
						...provider.env,
						SILUET_DATA_DIR: directory,
						SILUET_SERVER_HOST: studio.origin.hostname === "[::1]" ? "::1" : "127.0.0.1",
						SILUET_SERVER_PORT: studio.origin.port,
						SILUET_SERVER_ORIGIN: studio.origin.origin,
					},
					stdout: "pipe",
					stderr: "pipe",
					timeout: 10000,
				});
				const [code, output, error] = await Promise.all([
					server.exited,
					new Response(server.stdout).text(),
					new Response(server.stderr).text(),
				]);
				expect(code).toBe(1);
				expect(output).not.toMatch(/Listening on|Claim token|Setup URL/);
				expect(error).toContain(refusal);
				expect(await snapshot(directory)).toEqual(before);
			} finally {
				lock.close();
			}
			expect(provider.requests).toEqual([]);
		} finally {
			await provider.stop();
			await rm(home, { recursive: true, force: true });
		}
	});
