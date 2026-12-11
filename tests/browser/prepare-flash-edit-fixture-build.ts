import { readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
	flashEditAdmission,
	flashEditBlocker,
	flashEditReviewEvidence,
} from "../../src/lib/server/providers/toapis/flash-edit";
import { checkClientHeadroom } from "./client-headroom";

const [destination, tree = "HEAD"] = Bun.argv.slice(2);
if (!destination)
	throw new Error("Provide an empty temporary directory for the Flash fixture build.");
const root = resolve(destination);
if ((await readdir(root)).length)
	throw new Error("The Flash fixture build directory is not empty.");
if (flashEditBlocker({ ...flashEditAdmission, qualified: true }))
	throw new Error("The current pins do not match the reviewed Flash edit fixture.");

const archive = Bun.spawn(["git", "archive", tree], { stdout: "pipe", stderr: "inherit" });
const extract = Bun.spawn(["tar", "-x", "-C", root], {
	stdin: archive.stdout,
	stdout: "inherit",
	stderr: "inherit",
});
if ((await archive.exited) || (await extract.exited))
	throw new Error("Cannot extract fixture checkout.");

const provider = join(root, "src/lib/server/providers/toapis/flash-edit.ts");
const source = await readFile(provider, "utf8");
if (
	!source.includes(flashEditReviewEvidence.page) ||
	!source.includes(flashEditReviewEvidence.statusGuide) ||
	!source.includes(flashEditReviewEvidence.pricingGuide) ||
	!source.includes("qualified: false,")
)
	throw new Error("The requested tree does not contain the held Flash fixture terms.");
await writeFile(provider, source.replace("qualified: false,", "qualified: true,"));
await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");
for (const args of [
	["run", "prepare"],
	["run", "build"],
]) {
	const command = Bun.spawn([process.execPath, ...args], {
		cwd: root,
		stdout: "inherit",
		stderr: "inherit",
	});
	if (await command.exited) throw new Error(`Fixture build failed during ${args.join(" ")}.`);
}
await checkClientHeadroom(root, "Flash edit");
