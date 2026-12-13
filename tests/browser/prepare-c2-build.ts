/**
 * Build a disposable Queue + automatic Save fixture from the staged tree.
 * bun tests/browser/prepare-c2-build.ts <empty-directory>
 * SILUET_C2_BUILD=<directory> bun run smoke c2-delivery --workers=1
 * On Linux, repeat with SILUET_C2_FALLBACK=1 and --project=firefox.
 * The normal build (bun run build) is used for the offline restart.
 */
import { readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { $ } from "bun";
import { c2DeliveryRow, c2Task } from "../fixtures/video/c2-delivery";
import { checkClientHeadroom } from "./client-headroom";

const [destination, ...extra] = Bun.argv.slice(2);
if (!destination || extra.length) throw new Error("Provide an empty fixture directory.");
const root = resolve(destination);
if ((await readdir(root)).length) throw new Error("Fixture directory is not empty.");
const tree = (await $`git write-tree`.text()).trim();
await $`git archive ${tree} | tar -x -C ${root}`;
await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");

// Only the disposable server knows the synthetic row and the loopback task's colour.
// The client, the checked-in projections and the production runtime stay unmodified.
const runtime = join(root, "src/lib/server/services/owner/runtime.ts");
const source = await readFile(runtime, "utf8");
const seam = "readForSave: jobs.readForSave,";
if (source.split(seam).length !== 2) throw new Error("Missing automatic Save fixture seam.");
await writeFile(
	runtime,
	source.replace(
		seam,
		`${seam}
			c2ColourFor: (job) => job.task_id === ${JSON.stringify(c2Task)} ? "bt709" : undefined,`,
	),
);
const path = join(root, "src/lib/server/providers/poyo/video-queue.json");
const projection = JSON.parse(await readFile(path, "utf8"));
const row = c2DeliveryRow();
const matches = projection.rows.filter(
	(item: typeof row) =>
		item.key.model === row.key.model && item.key.operation === row.key.operation,
);
if (matches.length !== 1) throw new Error("Missing Seedance 2.5 text row.");
Object.assign(matches[0], row);
await writeFile(path, JSON.stringify(projection));
await $`bun run prepare && bun run build`.cwd(root);
await checkClientHeadroom(root, "C2 delivery");
