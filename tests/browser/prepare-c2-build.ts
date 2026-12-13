/**
 * Build the held control from the staged tree. Queue and Save qualify the ordinary build.
 * bun tests/browser/prepare-c2-build.ts <empty-directory>
 * SILUET_C2_BUILD=<directory> bun run --bun test:browser c2-delivery --project=chromium --workers=1
 * On Linux, repeat with SILUET_C2_FALLBACK=1 and --project=firefox.
 * Run bun run build first. Only the held control uses the temporary build.
 */
import { readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { $ } from "bun";
import { renderVideoComposerProjection } from "../../scripts/media-catalog/queue";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import { sameQueueKey, type VideoQueueRow } from "../../src/lib/shared/media-catalog/queue-row";
import type { VideoProjection } from "../../src/lib/shared/media-catalog/video-queue";
import { c2ProductionRows } from "../fixtures/video/c2-qualification";
import { checkClientHeadroom } from "./client-headroom";

const [destination, ...extra] = Bun.argv.slice(2);
if (!destination || extra.length) throw new Error("Provide an empty fixture directory.");
const root = resolve(destination);
if ((await readdir(root)).length) throw new Error("Fixture directory is not empty.");
const tree = (await $`git write-tree`.text()).trim();
await $`git archive ${tree} | tar -x -C ${root}`;
await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");

// Replace only the generated projections for the held control. The default build
// supplies the actual issuer, Queue path and original automatic Save.
const { held, qualified } = c2ProductionRows();
await checkClientHeadroom(process.cwd(), "C2 admission");
const server = join(root, "src/lib/server/providers/poyo/video-queue.json");
const projection: VideoProjection<VideoQueueRow> = JSON.parse(await readFile(server, "utf8"));
const client = join(root, "src/lib/shared/media-catalog/poyo-video-queue.json");
const matches = projection.rows.filter(({ key }) => sameQueueKey(key, held.key));
if (
	matches.length !== 1 ||
	canonicalJson(matches[0]) !== canonicalJson(qualified) ||
	renderVideoComposerProjection(projection) !== (await readFile(client, "utf8"))
)
	throw new Error("Unexpected C2 production projection.");
const rows = projection.rows.map((row) => (row === matches[0] ? held : row));
await writeFile(server, `${canonicalJson({ ...projection, rows })}\n`);
await writeFile(client, renderVideoComposerProjection({ ...projection, rows }));
await $`bun run prepare && bun run build`.cwd(root);
await checkClientHeadroom(root, "C2 held control");
