import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { startStudio } from "./built-studio";
import { claimStudio, signIn, test } from "./studio-test";

test("the production build starts, is set up, keeps its owner signed in and locks", async ({
	page,
}) => {
	const directory = await mkdtemp(join(tmpdir(), "siluet-smoke-"));
	try {
		const studio = await startStudio(directory);
		try {
			const health = await page.request.get(`${studio.origin}/healthz`);
			expect(await health.json()).toEqual({ status: "ok" });
			await claimStudio(page, studio);
			await page.getByRole("link", { name: "Skip for now" }).click();
			await page.getByRole("link", { name: "Continue to studio" }).click();
			await expect(page.getByText("ada", { exact: true })).toBeVisible();
			await page.reload();
			await expect(page.getByText("ada", { exact: true })).toBeVisible();

			// Signing out ends the process that held the key, and another one is there at once.
			await page.getByRole("button", { name: "Sign out" }).click();
			await expect(page).toHaveURL(`${studio.origin}/sign-in`);
			await signIn(page);
			await expect(page.getByText("ada", { exact: true })).toBeVisible();
		} finally {
			await studio.stop();
		}
		// Whatever the shell's umask, only the owner can read what the studio wrote.
		const files = await readdir(directory);
		expect(files).toContain("keyring");
		for (const file of files)
			expect([file, (await stat(join(directory, file))).mode & 0o077]).toEqual([file, 0]);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("the production build has no way to keep the key", async () => {
	const { exitCode, stdout } = Bun.spawnSync([
		"grep",
		"-rlE",
		"--include=*.js",
		"siluet\\.dev-",
		"build",
	]);
	// 1 says that it read the build and found nothing.
	expect([exitCode, stdout.toString()]).toEqual([1, ""]);
});
