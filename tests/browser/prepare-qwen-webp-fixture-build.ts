import { readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { checkClientHeadroom } from "./client-headroom";

const [destination, tree = "HEAD"] = Bun.argv.slice(2);
if (!destination)
	throw new Error("Provide an empty temporary directory for the Qwen fixture build.");
const root = resolve(destination);
if ((await readdir(root)).length) throw new Error("The fixture build directory is not empty.");
await checkClientHeadroom(process.cwd(), "Ordinary");

const archive = Bun.spawn(["git", "archive", tree], { stdout: "pipe", stderr: "inherit" });
const extract = Bun.spawn(["tar", "-x", "-C", root], {
	stdin: archive.stdout,
	stdout: "inherit",
	stderr: "inherit",
});
const [archived, extracted] = await Promise.all([archive.exited, extract.exited]);
if (archived || extracted) throw new Error("Cannot extract fixture checkout.");

async function replace(path: string, before: string, after: string) {
	const file = join(root, path);
	const source = await readFile(file, "utf8");
	if (source.split(before).length !== 2) throw new Error(`Fixture marker changed in ${path}.`);
	await writeFile(file, source.replace(before, after));
}

// The candidate is compiled only in this archive. Its server can start only with the
// fixture preload, which redirects the pinned calls and rejects every other destination.
await replace(
	"src/lib/shared/image-studio/local-webp.ts",
	"export const qwenWebpQualified: boolean = false;",
	"export const qwenWebpQualified: boolean = true;",
);
await replace(
	"src/hooks.server.ts",
	"if (building) return;",
	`if (building) return;
	if (Reflect.get(globalThis, Symbol.for("siluet.provider-fixture")) !== true)
		throw new Error("The Qwen qualification build requires the offline provider fixture.");`,
);
// Exercise all three real Save attempts without waiting for the production backoff.
await replace(
	"src/lib/server/services/owner/runtime.ts",
	"readForSave: jobs.readForSave,",
	"readForSave: jobs.readForSave,\n\t\t\tbackoff: [250, 500],",
);
await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");
for (const args of [
	["run", "prepare"],
	["run", "--bun", "build"],
]) {
	const command = Bun.spawn([process.execPath, ...args], {
		cwd: root,
		stdout: "inherit",
		stderr: "inherit",
	});
	if (await command.exited) throw new Error(`Fixture build failed during ${args.join(" ")}.`);
}
await checkClientHeadroom(root, "Qwen fixture");
