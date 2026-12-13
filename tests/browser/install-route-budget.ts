import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Only the measurement fixture gets IPC instrumentation. Its delivered fixtures own
// the Save worker; let the production admission and Gallery instance run as usual.
export async function installRouteBudget(root: string) {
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
}
