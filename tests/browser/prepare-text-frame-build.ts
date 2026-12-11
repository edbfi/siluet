import { appendFile, readdir, stat, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { clientBudgetBytes } from "../../scripts/bundle-budget";
import { deriveRows } from "../../scripts/media-catalog/derive";
import { composerRow } from "../../scripts/media-catalog/queue";
import { queueRow, shippedRow, textFrameCandidate } from "../../scripts/media-catalog/queue-build";
import { g14cTextFrameIssuers } from "../../src/lib/server/providers/poyo/text-frame-calibrations";
import { videoQueueRowFor } from "../../src/lib/server/providers/poyo/video-queue";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import type { VideoQueueRow } from "../../src/lib/shared/media-catalog/queue-row";
import { videoQueueRowFor as composerRowFor } from "../../src/lib/shared/media-catalog/video-queue";
import { textFrameKey, textFrameModels } from "../fixtures/video/text-frame-cases";

const [destination, ...extra] = Bun.argv.slice(2);
if (!destination || extra.length)
	throw new Error("Provide only an empty directory to qualify the current HEAD.");
const root = resolve(destination);
if ((await readdir(root)).length)
	throw new Error("The qualification build directory is not empty.");
const rows = deriveRows();
const missing = textFrameModels.flatMap((model) => {
	const row = rows.find((row) => row.model === model);
	const candidate = row && textFrameCandidate(row);
	if (!row || !candidate) throw new Error(`Missing exact qualification candidate for ${model}.`);
	const issued = g14cTextFrameIssuers.some(
		(issuer) => issuer.model === model && issuer.digest === candidate.contract,
	);
	const key = textFrameKey(model);
	const projected = queueRow(row, key.operation);
	if (typeof projected === "string" || (projected.contract === candidate.contract) !== issued)
		throw new Error(`The shipped projection disagrees with issuance for ${model}.`);
	const server = shippedRow(projected) as VideoQueueRow;
	if (
		canonicalJson(server) !== canonicalJson(videoQueueRowFor(key) ?? null) ||
		canonicalJson(composerRow(server)) !== canonicalJson(composerRowFor(key) ?? null)
	)
		throw new Error(`The checked-in projections disagree with the derivation for ${model}.`);
	return issued ? [] : [{ model, digest: candidate.contract }];
});

const archive = Bun.spawn(["git", "archive", "HEAD"], { stdout: "pipe", stderr: "inherit" });
const extract = Bun.spawn(["tar", "-x", "-C", root], {
	stdin: archive.stdout,
	stdout: "inherit",
	stderr: "inherit",
});
const [archived, extracted] = await Promise.all([archive.exited, extract.exited]);
if (archived || extracted) throw new Error("Cannot extract qualification checkout.");

await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");
const steps: string[][] = [];
if (missing.length) {
	// Issue held candidates in this isolated build only, without supplying calibration data.
	await appendFile(
		join(root, "src/lib/server/providers/poyo/text-frame-calibrations.ts"),
		`
for (const {model, digest} of ${JSON.stringify(missing)} as const) {
	const issuer = textFrameIssuer(model, digest);
	g14cTextFrameIssuers.push(issuer);
	(textFrameIssuers as TextFrameIssuer[]).push(issuer);
}
`,
	);
	steps.push(["scripts/media-catalog/derive.ts"]);
}
console.log(`G14c build uses ${missing.length ? "fixture" : "production"} projections.`);
steps.push(["run", "--bun", "prepare"], ["run", "--bun", "build"]);
for (const args of steps) {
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
