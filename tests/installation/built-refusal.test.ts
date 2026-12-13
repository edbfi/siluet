import { expect, test } from "bun:test";
import { readdir, readFile, rm } from "node:fs/promises";
import { createDevelopmentInstallation } from "../fixtures/db/development-installation";
import { createDevelopmentLayout, developmentLayouts } from "../fixtures/db/development-layout";
import { createOwnerDirectory } from "../fixtures/owner-directory";

const guidance =
	"This installation uses the old development schema. Keep its directory as a backup and choose a new empty directory to recreate the studio.";

for (const version of [undefined, "v3"] as const)
	test(`the built studio refuses a ${version ?? "bare-UUID"} development database before announcing setup or listening`, async () => {
		const directory = await createOwnerDirectory();
		try {
			await createDevelopmentInstallation(directory, version);
			await expectStartupRefusal(directory);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});

test.each(
	developmentLayouts.filter(
		({ name, version }) => name === "Gallery positioned layers" || version === 8,
	),
)(
	"the built studio and interactive recovery refuse the $name v$version database without changing files",
	async (layout) => {
		const directory = await createOwnerDirectory();
		try {
			const { database, marker, text } = await createDevelopmentLayout(directory, layout);
			const names = (await readdir(directory)).sort();
			const bytes = await readFile(database);
			await expectStartupRefusal(directory);

			let output = "";
			const child = Bun.spawn([process.execPath, "scripts/owner-recover.ts"], {
				env: { ...process.env, SILUET_DATA_DIR: directory },
				terminal: {
					cols: 160,
					rows: 24,
					data(_, chunk) {
						output += Buffer.from(chunk).toString();
						// Ensure a regression that reaches the first prompt can still exit.
						if (output.includes("New password:")) child.terminal?.write("\x03");
					},
				},
			});
			try {
				expect(await child.exited).toBe(1);
				expect(output).toContain(guidance);
				expect(output).not.toContain("New password:");
			} finally {
				child.terminal?.close();
			}
			expect(await readFile(marker, "utf8")).toBe(text);
			expect(await readFile(database)).toEqual(bytes);
			expect((await readdir(directory)).sort()).toEqual(names);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	},
);

async function expectStartupRefusal(directory: string) {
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
	expect(error).toContain(guidance);
	expect(output).not.toMatch(/Listening on|Setup URL:|Claim token:/);
}
