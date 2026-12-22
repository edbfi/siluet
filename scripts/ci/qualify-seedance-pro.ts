// Runs the Seedance 1.0 Pro trial suite. The tests need an active build stamp, which the
// repository keeps null. Only a disposable copy of the current commit ever sets it.
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { extractCheckout } from "../../tests/browser/prepare-offline-fixture";
import { chunk, defaultWorkers, runBatches, summarize } from "../test";

const jobs = "src/lib/server/services/jobs";
const expected = [
	"authority",
	"checks",
	"completion",
	"limits",
	"lists",
	"queue",
	"receipt",
	"recovery",
	"save",
	"status",
	"submit",
].map((name) => `${jobs}/seedance-pro-${name}.qualification.test.ts`);
const checkout = resolve(import.meta.dir, "../..");
process.chdir(checkout);
if (Bun.argv.length > 2) throw new Error("The Seedance Pro suite takes no arguments.");
if ((await Bun.$`git status --porcelain`.text()).trim())
	throw new Error("Run the Seedance Pro suite from a clean checkout.");
const commit = (await Bun.$`git rev-parse --verify HEAD`.text()).trim();
const tree = (await Bun.$`git rev-parse --verify ${`${commit}^{tree}`}`.text()).trim();

let interrupted: "SIGINT" | "SIGTERM" | "SIGHUP" | undefined;
let run: ReturnType<typeof runBatches> | undefined;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
	process.on(signal, () => {
		interrupted = signal;
		run?.stop(signal);
	});

const copy = await mkdtemp(join(tmpdir(), "siluet-seedance-pro-"));
try {
	const replaceOnce = await extractCheckout(copy, commit);
	await replaceOnce(
		"src/lib/server/services/queue/contracts/shared-video-binding.ts",
		"export const activeSeedanceStamp: string | null = null;",
		`export const activeSeedanceStamp: string | null = "${commit} ${tree} seedance-pro-candidate";`,
	);
	await symlink(join(checkout, "node_modules"), join(copy, "node_modules"), "dir");
	const suite = new Bun.Glob("src/**/seedance-pro-*.qualification.test.ts");
	const found = await Array.fromAsync(suite.scan(copy));
	if (!isDeepStrictEqual(found.sort(), expected))
		throw new Error(`Expected exactly these Seedance Pro files:\n${expected.join("\n")}`);
	const files = found.map((file) => `./${file}`);
	if (interrupted) throw new Error(`Stopped by ${interrupted}.`);

	run = runBatches({
		cwd: copy,
		batches: chunk(files, 1),
		workers: defaultWorkers(),
		env: {
			...process.env,
			// Bun refuses test.only in CI. Elsewhere it silently leaves out the other tests.
			CI: "true",
			// The fixture compares these with the stamp it loads. They cannot set it.
			SILUET_SEEDANCE_PRO_COMMIT: commit,
			SILUET_SEEDANCE_PRO_TREE: tree,
		},
	});
	const { results, stopped } = await run.done;
	if (stopped) throw new Error(`Stopped by ${stopped}.`);
	process.exitCode = summarize(results, files.length, undefined);
	// A skipped test means the copy lost its stamp.
	for (const { files, tests, skipped } of results)
		if (!tests || skipped) {
			process.exitCode = 1;
			console.error(`${files[0]} ran ${tests - skipped} tests and skipped ${skipped}.`);
		}
} finally {
	await rm(copy, { recursive: true, force: true });
}
