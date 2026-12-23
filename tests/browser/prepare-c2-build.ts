/**
 * Build a disposable C2 control from the staged tree after the ordinary build.
 * bun tests/browser/prepare-c2-build.ts <empty-directory> [--auto]
 * See scripts/ci/qualify-c2.sh for the browser and measurement commands.
 */
import { readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { $ } from "bun";
import { renderVideoComposerProjection } from "../../scripts/media-catalog/queue";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import { sameQueueKey, type VideoQueueRow } from "../../src/lib/shared/media-catalog/queue-row";
import type { VideoProjection } from "../../src/lib/shared/media-catalog/video-queue";
import { c2AutoFixture, c2ProductionRows } from "../fixtures/video/c2-qualification";
import { checkClientHeadroom } from "./client-headroom";

const [destination, ...extra] = Bun.argv.slice(2);
const auto = extra.length === 1 && extra[0] === "--auto";
if (!destination || (extra.length && !auto)) throw new Error("Provide an empty fixture directory.");
const root = resolve(destination);
if ((await readdir(root)).length) throw new Error("Fixture directory is not empty.");
const tree = (await $`git write-tree`.text()).trim();
await $`git archive ${tree} | tar -x -C ${root}`;
await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");

// Always start from the exact production projections.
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
const candidate = auto ? c2AutoFixture() : undefined;
if (candidate) {
	// The synthetic issuer is local to this copy. Production knows neither expanded digest.
	const replace = async (name: string, seam: string, injection: string) => {
		const file = join(root, "src/lib/server/providers/poyo", name);
		const source = await readFile(file, "utf8");
		if (source.split(seam).length !== 2) throw Error(`Missing C2 archive seam in ${name}.`);
		await writeFile(file, source.replace(seam, injection));
	};
	const { qualification } = candidate;
	await replace(
		"video-queue.ts",
		'export const currentC2 = c2Evidence(reviewManualTerms(c2Key)[0] ?? "");',
		`export const currentC2 = ${JSON.stringify(qualification)} as const;`,
	);
	const start = "export const c2Issuers: readonly C2Issuer[] = [";
	const { digest, profile } = qualification.issuers[0];
	await replace("c2-qualification.ts", start, `${start}\n${JSON.stringify({ digest, profile })},`);
}
const rows = projection.rows.map((row) =>
	row === matches[0] ? (candidate?.qualified ?? held) : row,
);
await writeFile(server, `${canonicalJson({ ...projection, rows })}\n`);
await writeFile(client, renderVideoComposerProjection({ ...projection, rows }));
await $`bun run prepare && bun run build`.cwd(root);
await checkClientHeadroom(root, auto ? "C2 Auto candidate" : "C2 held control");
