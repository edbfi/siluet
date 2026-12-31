import { expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scripts } from "../../../../package.json";
import { imageEnv } from "../../../../scripts/start";

async function tempFiles(env: Record<string, string>) {
	const folder = await realpath(await mkdtemp(join(tmpdir(), "siluet-temp-")));
	try {
		const child = Bun.spawn([process.execPath, join(import.meta.dir, "temp-files.fixture.ts")], {
			env: { ...process.env, ...env, TMPDIR: folder },
			stderr: "inherit",
		});
		const [code, output] = await Promise.all([child.exited, new Response(child.stdout).text()]);
		expect(code).toBe(0);
		return JSON.parse(output);
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
}

test.skipIf(process.platform !== "linux")(
	"sharp opens no temp file for any kind of image (Linux only, where /proc shows open files)",
	async () => {
		const [found, control] = await Promise.all([
			tempFiles(imageEnv),
			tempFiles({ VIPS_DISC_THRESHOLD: "1m" }),
		]);
		expect(found).toEqual([]);
		expect(control).toContain("webp");
	},
	60_000,
);

test("every way to start Siluet has the same setting", () => {
	const setting = Object.entries(imageEnv)[0]?.join("=") ?? "";
	for (const script of [scripts.dev, scripts.test]) expect(script).toStartWith(`${setting} `);
});
