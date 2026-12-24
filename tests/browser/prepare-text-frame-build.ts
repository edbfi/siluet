import { readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { clientBudgetBytes } from "../../scripts/bundle-budget";
import { deriveRows } from "../../scripts/media-catalog/derive";
import { composerRow, renderVideoComposerProjection } from "../../scripts/media-catalog/queue";
import { queueRow, shippedRow } from "../../scripts/media-catalog/queue-build";
import { videoQueueRowFor } from "../../src/lib/server/providers/poyo/video-queue";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import { sameQueueKey, type VideoQueueRow } from "../../src/lib/shared/media-catalog/queue-row";
import {
	videoQueueRowFor as composerRowFor,
	type VideoProjection,
} from "../../src/lib/shared/media-catalog/video-queue";
import {
	candidateFor,
	measureAuto,
	standardFixedFixture,
} from "../fixtures/video/text-frame-candidate";
import { textFrameKey, textFrameModels } from "../fixtures/video/text-frame-cases";

const [destination, ...extra] = Bun.argv.slice(2);
if (!destination || extra.length)
	throw new Error("Provide only an empty directory to qualify the current HEAD.");
const root = resolve(destination);
if ((await readdir(root)).length)
	throw new Error("The qualification build directory is not empty.");
const rows = deriveRows();
for (const model of textFrameModels) {
	const row = rows.find((row) => row.model === model);
	if (!row) throw new Error(`Missing G14c model ${model}.`);
	const candidate = candidateFor(model, model === "seedance-2");
	const key = textFrameKey(model);
	const projected = queueRow(row, key.operation);
	if (typeof projected === "string" || projected.contract !== candidate.contract)
		throw new Error(`The shipped projection disagrees with issuance for ${model}.`);
	const server = shippedRow(projected) as VideoQueueRow;
	if (
		canonicalJson(server) !== canonicalJson(videoQueueRowFor(key) ?? null) ||
		canonicalJson(composerRow(server)) !== canonicalJson(composerRowFor(key) ?? null)
	)
		throw new Error(`The checked-in projections disagree with the derivation for ${model}.`);
}

const archive = Bun.spawn(["git", "archive", "HEAD"], { stdout: "pipe", stderr: "inherit" });
const extract = Bun.spawn(["tar", "-x", "-C", root], {
	stdin: archive.stdout,
	stdout: "inherit",
	stderr: "inherit",
});
const [archived, extracted] = await Promise.all([archive.exited, extract.exited]);
if (archived || extracted) throw new Error("Cannot extract qualification checkout.");

await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");
// Use the checked-in application for Auto. Only the historical pass replaces
// Standard's row, keeping the real calibrations and both sets of Save permissions.
const server = join(root, "src/lib/server/providers/poyo/video-queue.json");
const browser = join(root, "src/lib/shared/media-catalog/poyo-video-queue.json");
const projection: VideoProjection<VideoQueueRow> = JSON.parse(await readFile(server, "utf8"));
const row = standardFixedFixture();
const matches = projection.rows.filter(({ key }) => sameQueueKey(key, row.key));
if (
	matches.length !== 1 ||
	canonicalJson(matches[0]) !== canonicalJson(videoQueueRowFor(row.key) ?? null) ||
	renderVideoComposerProjection(projection) !== (await readFile(browser, "utf8"))
)
	throw Error("Unexpected G14c production projection.");
if (!measureAuto) {
	const fixed = {
		...projection,
		rows: projection.rows.map((original) => (original === matches[0] ? row : original)),
	};
	await writeFile(server, `${canonicalJson(fixed)}\n`);
	await writeFile(browser, renderVideoComposerProjection(fixed));
}
console.log(`G14c build uses ${measureAuto ? "production" : "historical fixed"} projections.`);
for (const args of [
	["run", "--bun", "prepare"],
	["run", "--bun", "build"],
]) {
	const command = Bun.spawn([process.execPath, ...args], {
		cwd: root,
		stdout: "inherit",
		stderr: "inherit",
	});
	if (await command.exited) throw new Error(`Qualification build failed during ${args.join(" ")}.`);
}

const client = join(root, ".svelte-kit/output/client");
let bytes = 0;
for (const path of await readdir(client, { recursive: true })) {
	if (/\.(m?js|css)$/.test(path)) bytes += (await stat(join(client, path))).size;
}
const headroom = clientBudgetBytes - bytes;
if (!bytes || headroom < 2 * 1024)
	throw new Error(`G14c client bundle has ${headroom} bytes of budget headroom.`);
console.log(`G14c client bundle: ${bytes} bytes, ${headroom} bytes of budget headroom.`);
