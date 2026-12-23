import { Database } from "bun:sqlite";
import { chmod, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { startProviderFixtures } from "../fixtures/provider-connections";
import { expectMarkersRefused, snapshot, storage } from "./archive-storage";
import { startStudio } from "./built-studio";
import { claimOwner } from "./owner-session";
import { test } from "./studio-test";
import { pairBuild, pollBuild } from "./wide-qualification";

test.skip(!process.env.SILUET_PAIR_CANDIDATE, "Requires both guarded HappyWan builds");
test.skip(
	({ browserName }) => browserName !== "chromium",
	"Storage isolation is independent of playback",
);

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

for (const version of ["p16", "v16"])
	test(`claimed ${version} refuses the opposite build before the recovery lock`, async ({
		page,
	}) => {
		const { single, pair } = await pairBuild();
		const [own, other] = version === "p16" ? [pair, single] : [single, pair];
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
			const id = marker.slice(-36);
			const ordinary = await storage(single);
			const guarded = await storage(pair);
			await expectMarkersRefused(
				directory,
				[
					[id, guarded],
					[`v9\n${id}`, guarded],
					[`v15\n${id}`, guarded],
					[`v15\n${id}`, ordinary, "old development schema"],
					[`p15\n${id}`, guarded],
					[`p15\n${id}`, ordinary],
					[`q16\n${id}`, guarded],
					[`s16\n${id}`, guarded],
				],
				[marker, original],
			);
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

test("the polling archive requires its own preload and marker", async ({ page }) => {
	test.skip(!process.env.SILUET_PAIR_POLL_CANDIDATE, "Requires the guarded polling build");
	const { single, pair } = await pairBuild();
	const poll = await pollBuild();
	const home = await createOwnerDirectory("siluet-pair-");
	const directory = join(home, "studio");
	const provider = startProviderFixtures();
	// The preload path is relative, so the working directory selects the binding.
	const start = (cwd: string) => startStudio(directory, "0", false, provider.env, poll, cwd);
	try {
		await mkdir(directory, { mode: 0o700 });
		await expect(start(process.cwd())).rejects.toThrow("Studio stopped before it was ready");
		expect(await readdir(directory)).toEqual([]);
		const studio = await start(poll);
		try {
			await claimOwner(page, studio, crypto.randomUUID());
			await page.goto("about:blank");
		} finally {
			await studio.stop();
		}
		const marker = await readFile(join(directory, "installation.id"), "utf8");
		const stamp = await readFile(join(poll, "wide-source"), "utf8");
		expect(marker.slice(0, -36)).toBe(`q16 ${stamp}\n`);
		const own = await storage(poll);
		const altered = marker.replace(/^q16 ./, marker[4] === "0" ? "q16 1" : "q16 0");
		await expectMarkersRefused(directory, [
			[marker, await storage(pair)],
			[marker, await storage(single)],
			[altered, own],
			[marker.replace(/^q16 /, "q15 "), own],
			[
				marker.replace(/^q16 /, "s16 ").replace("pair-poll-candidate", "seedance-pro-candidate"),
				own,
			],
			[`q16\n${marker.slice(-36)}`, own],
			[`p16\n${marker.slice(-36)}`, own],
			[`v16\n${marker.slice(-36)}`, own],
		]);
		const reopened = await own.openInstallation(directory, "recovery");
		expect(reopened.id).toBe(marker.slice(-36));
		await reopened.close();
		expect(provider.requests).toEqual([]);
	} finally {
		await provider.stop();
		await rm(home, { recursive: true, force: true });
	}
});
