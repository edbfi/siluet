import { readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { briaGifQualified } from "../../src/lib/shared/image-studio/bria-gif";

import { checkClientHeadroom } from "./client-headroom";

const [destination, tree = "HEAD"] = Bun.argv.slice(2);
if (!destination) throw new Error("Provide an empty directory for the Bria GIF fixture build.");
const root = resolve(destination);
if ((await readdir(root)).length || briaGifQualified)
	throw new Error("The Bria GIF fixture build requires an empty directory and a held source tree.");

const archive = Bun.spawn(["git", "archive", tree], { stdout: "pipe", stderr: "inherit" });
const extract = Bun.spawn(["tar", "-x", "-C", root], {
	stdin: archive.stdout,
	stdout: "inherit",
	stderr: "inherit",
});
const statuses = await Promise.all([archive.exited, extract.exited]);
if (statuses.some((status) => status !== 0)) throw new Error("Cannot extract fixture checkout.");

const gate = join(root, "src/lib/shared/image-studio/bria-gif.ts");
const source = await readFile(gate, "utf8");
const held = "export const briaGifQualified: boolean = false;";
if (source.split(held).length !== 2) throw new Error("Expected one held Bria GIF gate.");
await writeFile(gate, source.replace(held, "export const briaGifQualified: boolean = true;"));
await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");
for (const args of [
	["run", "prepare"],
	["run", "--bun", "build"],
	[
		"test",
		"src/lib/server/services/file-edit/bria-webp.test.ts",
		"--test-name-pattern",
		"Bria gif",
	],
]) {
	const command = Bun.spawn([process.execPath, ...args], {
		cwd: root,
		stdout: "inherit",
		stderr: "inherit",
	});
	if (await command.exited) throw new Error(`Fixture build failed during ${args.join(" ")}.`);
}
await checkClientHeadroom(root, "Bria GIF fixture");
console.log(`BRIA-GIF-FIXTURE ${(await Bun.$`git rev-parse ${tree}`.quiet()).text().trim()}`);
