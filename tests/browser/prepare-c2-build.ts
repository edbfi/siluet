/**
 * Build a disposable C2 control from the staged tree after the ordinary build.
 * bun tests/browser/prepare-c2-build.ts <empty-directory> [--fixed]
 * See scripts/ci/qualify-c2.sh for the browser and measurement commands.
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
const useFixed = extra.length === 1 && extra[0] === "--fixed";
if (!destination || (extra.length && !useFixed))
	throw new Error("Provide an empty fixture directory.");
const root = resolve(destination);
if ((await readdir(root)).length) throw new Error("Fixture directory is not empty.");
const tree = (await $`git write-tree`.text()).trim();
await $`git archive ${tree} | tar -x -C ${root}`;
await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");

// Always start from the exact production projections.
const { held, fixed, qualified } = c2ProductionRows();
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
const rows = projection.rows.map((row) => (row === matches[0] ? (useFixed ? fixed : held) : row));
await writeFile(server, `${canonicalJson({ ...projection, rows })}\n`);
await writeFile(client, renderVideoComposerProjection({ ...projection, rows }));
await $`bun run prepare && bun run build`.cwd(root);
await checkClientHeadroom(root, useFixed ? "C2 fixed fallback" : "C2 held control");
