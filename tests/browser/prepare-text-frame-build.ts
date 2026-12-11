import { appendFile, readdir, stat, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { clientBudgetBytes } from "../../scripts/bundle-budget";
import { deriveRows } from "../../scripts/media-catalog/derive";
import { textFrameCandidate } from "../../scripts/media-catalog/queue-build";
import { g14cTextFrameIssuers } from "../../src/lib/server/providers/poyo/text-frame-calibrations";
import { videoQueueRowFor } from "../../src/lib/server/providers/poyo/video-queue";
import { videoQueueRowFor as composerRowFor } from "../../src/lib/shared/media-catalog/video-queue";
import { offersCell } from "../../src/lib/shared/video-studio/cells";
import { textFrameCases, textFrameKey, textFrameModels } from "../fixtures/video/text-frame-cases";

const [destination, tree = "HEAD"] = Bun.argv.slice(2);
if (!destination) throw new Error("Provide an empty directory for the qualification build.");
const root = resolve(destination);
if ((await readdir(root)).length)
	throw new Error("The qualification build directory is not empty.");
const rows = deriveRows();
const missing = textFrameModels.flatMap((model) => {
	const row = rows.find((row) => row.model === model);
	const candidate = row && textFrameCandidate(row);
	if (!candidate) throw new Error(`Missing exact qualification candidate for ${model}.`);
	const issued = g14cTextFrameIssuers.some(({ digest }) => digest === candidate.contract);
	const key = textFrameKey(model);
	const server = videoQueueRowFor(key);
	const composer = composerRowFor(key);
	const projected = server?.contract === candidate.contract;
	for (const { ratio } of textFrameCases.filter(
		(entry) => entry.model === model && !entry.historical,
	)) {
		const cell = { resolution: "1080p", aspect_ratio: ratio };
		if ([server, composer].some((row) => row && offersCell(row.cells, cell) !== issued))
			throw new Error(`The shipped 1080p ${ratio} cell disagrees with issuance for ${model}.`);
	}
	if (issued !== projected)
		throw new Error(`The shipped projection disagrees with issuance for ${model}.`);
	return issued ? [] : [{ model, digest: candidate.contract }];
});

const archive = Bun.spawn(["git", "archive", tree], { stdout: "pipe", stderr: "inherit" });
const extract = Bun.spawn(["tar", "-x", "-C", root], {
	stdin: archive.stdout,
	stdout: "inherit",
	stderr: "inherit",
});
const [archived, extracted] = await Promise.all([archive.exited, extract.exited]);
if (archived || extracted) throw new Error("Cannot extract qualification checkout.");

// Issue prospective digests in this isolated build only. This never supplies calibration data.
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
await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");
for (const args of [
	["scripts/media-catalog/derive.ts"],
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
if (!bytes || bytes > clientBudgetBytes)
	throw new Error(`G14c client bundle is ${bytes} bytes with a ${clientBudgetBytes}-byte budget.`);
console.log(`G14c client bundle: ${bytes} of ${clientBudgetBytes} bytes.`);
