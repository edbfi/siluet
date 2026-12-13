import { readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { checkClientHeadroom } from "./client-headroom";

const [destination, tree = "HEAD"] = Bun.argv.slice(2);
if (!destination) throw new Error("Provide an empty directory for the M1b fixture build.");
const root = resolve(destination);
if ((await readdir(root)).length) throw new Error("The M1b fixture directory is not empty.");

const archive = Bun.spawn(["git", "archive", tree], { stdout: "pipe", stderr: "inherit" });
const extract = Bun.spawn(["tar", "-x", "-C", root], { stdin: archive.stdout, stderr: "inherit" });
const [archived, extracted] = await Promise.all([archive.exited, extract.exited]);
if (archived || extracted) throw new Error("Cannot extract fixture checkout.");

async function replaceOnce(path: string, before: string, after: string) {
	const file = join(root, path);
	const source = await readFile(file, "utf8");
	if (source.split(before).length !== 2) throw new Error(`Unexpected fixture source in ${path}.`);
	await writeFile(file, source.replace(before, after));
}

// Install the guard before enabling the held route. Never open owner storage
// without the loopback provider transport, even if the fixture is rebuilt.
await replaceOnce(
	"src/hooks.server.ts",
	"if (building) return;",
	`if (building) return;
 if (dev || Reflect.get(globalThis, Symbol.for("siluet.fixture.fetch")) !== globalThis.fetch ||
     !["127.0.0.1", "::1"].includes(process.env.SILUET_SERVER_HOST ?? "")) {
   throw new Error("Offline qualification requires the loopback fixture transport.");
 }`,
);
await replaceOnce(
	"scripts/start.ts",
	'SILUET_SERVER_BODY_SIZE_LIMIT: "32000000"',
	'SILUET_SERVER_BODY_SIZE_LIMIT: "60000000"',
);
await replaceOnce(
	"src/lib/server/services/file-edit/mp4-qualification.ts",
	"export const localMp4Qualified: boolean = false;",
	"export const localMp4Qualified: boolean = true;",
);
await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");
for (const step of ["prepare", "build"]) {
	const command = Bun.spawn([process.execPath, "run", step], {
		cwd: root,
		stdout: "inherit",
		stderr: "inherit",
	});
	if (await command.exited) throw new Error(`M1b fixture build failed during ${step}.`);
}
await checkClientHeadroom(root, "M1b");
