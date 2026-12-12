import { readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { checkClientHeadroom } from "./client-headroom";

const [destination, tree = "HEAD"] = Bun.argv.slice(2);
if (!destination)
	throw new Error("Provide an empty temporary directory for the positioned-layer build.");
const root = resolve(destination);
if ((await readdir(root)).length) throw new Error("The fixture build directory is not empty.");
const archive = Bun.spawn(["git", "archive", tree], { stdout: "pipe", stderr: "inherit" });
const extract = Bun.spawn(["tar", "-x", "-C", root], { stdin: archive.stdout, stderr: "inherit" });
const [archiveStatus, extractStatus] = await Promise.all([archive.exited, extract.exited]);
if (archiveStatus || extractStatus) throw new Error("Cannot extract fixture checkout.");

const admission = join(root, "src/lib/server/providers/poyo/layer-admission.ts");
const source = await readFile(admission, "utf8");
const held = "poyoLayerQualification = { qualified: false }";
if (!source.includes(held)) throw new Error("The Poyo production layer gate must be closed.");
await writeFile(admission, source.replace(held, "poyoLayerQualification = { qualified: true }"));
await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");
const build = Bun.spawn([process.execPath, "run", "--bun", "build"], {
	cwd: root,
	stdout: "inherit",
	stderr: "inherit",
});
if (await build.exited) throw new Error("The positioned-layer fixture build failed.");
await checkClientHeadroom(root, "Positioned layers");
