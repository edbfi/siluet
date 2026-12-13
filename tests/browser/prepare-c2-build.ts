/**
 * Build a disposable Queue + automatic Save fixture from the staged tree.
 * bun tests/browser/prepare-c2-build.ts <empty-directory>
 * SILUET_C2_BUILD=<directory> bun run --bun test:browser c2-delivery --project=chromium --workers=1
 * On Linux, repeat with SILUET_C2_FALLBACK=1 and --project=firefox.
 * The normal build (bun run build) is used for the offline restart.
 */
import { readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { $ } from "bun";
import { renderVideoComposerProjection } from "../../scripts/media-catalog/queue";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import { sameQueueKey, type VideoQueueRow } from "../../src/lib/shared/media-catalog/queue-row";
import type { VideoProjection } from "../../src/lib/shared/media-catalog/video-queue";
import { c2QualificationFixture } from "../fixtures/video/c2-qualification";
import { checkClientHeadroom } from "./client-headroom";

const [destination, ...extra] = Bun.argv.slice(2);
if (!destination || extra.length) throw new Error("Provide an empty fixture directory.");
const root = resolve(destination);
if ((await readdir(root)).length) throw new Error("Fixture directory is not empty.");
const tree = (await $`git write-tree`.text()).trim();
await $`git archive ${tree} | tar -x -C ${root}`;
await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");

// Keep the server row held. Review and Queue must qualify the exact request, and
// automatic Save must authenticate its claim against the historical issuer.
const { held, qualified, qualification } = c2QualificationFixture();
async function inject(file: string, seam: string, addition: string) {
	const path = join(root, "src/lib/server/services", file);
	const source = await readFile(path, "utf8");
	if (source.split(seam).length !== 2) throw new Error(`Missing C2 fixture seam in ${file}.`);
	await writeFile(path, source.replace(seam, `${seam}\n${addition}`));
}
await inject(
	"queue/derived-video.ts",
	"export const derivedVideoRows: DerivedVideoRows = {",
	`c2: ${JSON.stringify(qualification)},`,
);
await inject(
	"owner/runtime.ts",
	"readForSave: jobs.readForSave,",
	`c2Issuers: ${JSON.stringify(qualification.issuers)},`,
);

// Rebuild only the disposable browser projection, through the ordinary compact encoder.
const server = join(root, "src/lib/server/providers/poyo/video-queue.json");
const projection: VideoProjection<VideoQueueRow> = JSON.parse(await readFile(server, "utf8"));
const client = join(root, "src/lib/shared/media-catalog/poyo-video-queue.json");
const matches = projection.rows.filter(({ key }) => sameQueueKey(key, held.key));
if (
	matches.length !== 1 ||
	canonicalJson(matches[0]) !== canonicalJson(held) ||
	renderVideoComposerProjection(projection) !== (await readFile(client, "utf8"))
)
	throw new Error("Unexpected C2 fixture baseline.");
const rows = projection.rows.map((row) => (row === matches[0] ? qualified : row));
await writeFile(client, renderVideoComposerProjection({ ...projection, rows }));
await $`bun run prepare && bun run build`.cwd(root);
await checkClientHeadroom(root, "C2 delivery");
