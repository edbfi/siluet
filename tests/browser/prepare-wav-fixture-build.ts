import { readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { clientBudgetBytes } from "../../scripts/bundle-budget";

const [destination, tree = "HEAD", mode] = Bun.argv.slice(2);
if (!destination) throw new Error("Provide an empty temporary directory for the W1 fixture.");
const root = resolve(destination);
if ((await readdir(root)).length) throw new Error("The W1 fixture directory is not empty.");

const archive = Bun.spawn(["git", "archive", tree], { stdout: "pipe", stderr: "inherit" });
const extract = Bun.spawn(["tar", "-x", "-C", root], { stdin: archive.stdout, stderr: "inherit" });
const [archiveStatus, extractStatus] = await Promise.all([archive.exited, extract.exited]);
if (archiveStatus || extractStatus) throw new Error("Cannot extract fixture checkout.");

const gate = join(root, "src/lib/server/services/file-edit/wav-qualification.ts");
const production = await readFile(gate, "utf8");
const held = "export const localWavQualified: boolean = false;";
if (!production.includes(held)) throw new Error("The W1 production gate must be closed.");
await writeFile(gate, production.replace(held, "export const localWavQualified: boolean = true;"));

// Only the measurement fixture gets IPC instrumentation. Its delivered fixtures own
// the Save worker; let the production admission and Gallery instance run as usual.
if (mode === "--route-budget") {
	const runtime = join(root, "src/lib/server/services/owner/runtime.ts");
	const source = await readFile(runtime, "utf8");
	const startWorker = "\t\t\t\tautoSave.start();";
	const gallery =
		"\t\tconst gallery = createGallery(installation, { record, onRemovalCommitted: autoSave.discard });";
	const stagePool = "streamed: await scratch.streamed(),";
	if (![startWorker, gallery, stagePool].every((line) => source.includes(line)))
		throw new Error("Cannot attach the S2 budget to the studio runtime.");
	await writeFile(
		runtime,
		'import { createWavBudget } from "../../../../../scripts/media-cleanup/wav-budget-server";\n' +
			'import { wavRouteFaults } from "../../../../../scripts/media-cleanup/wav-route-faults";\n' +
			source
				.replace(startWorker, "")
				.replace(
					"const stages = createStages",
					'const faults = process.argv.includes("--wav-route-faults") ? wavRouteFaults(installation, scratch) : undefined;\n' +
						"\t\tconst budget = createWavBudget(installation, faults);\n\t\tconst stages = createStages",
				)
				.replace(stagePool, `${stagePool} writeStreamed: budget.writeStreamed,`)
				.replace(gallery, `${gallery}\n\t\tbudget.attach(gallery, stages);`),
	);
} else if (mode !== undefined) {
	throw new Error("Unknown W1 fixture mode.");
}

await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");
const build = Bun.spawn([process.execPath, "run", "--bun", "build"], {
	cwd: root,
	stdout: "inherit",
	stderr: "inherit",
});
if (await build.exited) throw new Error("The W1 fixture build failed.");
const client = join(root, ".svelte-kit/output/client");
let bytes = 0;
for (const path of await readdir(client, { recursive: true })) {
	if (/\.(m?js|css)$/.test(path)) bytes += (await stat(join(client, path))).size;
}
const headroom = clientBudgetBytes - bytes;
if (!bytes || headroom < 2048)
	throw new Error(`The W1 fixture has ${headroom} bytes of client headroom.`);
console.log(`W1 fixture client: ${bytes} bytes, ${headroom} bytes of headroom.`);
