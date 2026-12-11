// Exercise an issued candidate on the production build. An unissued candidate uses an isolated
// fixture build. A re-pin without a candidate exercises the holds on the production build.
import { appendFile, readdir, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { deriveRows } from "../../scripts/media-catalog/derive";
import {
	composerRow as projectComposerRow,
	queueProjection,
} from "../../scripts/media-catalog/queue";
import { seedanceFrameCandidate, shippedRow } from "../../scripts/media-catalog/queue-build";
import { seedanceFrameIssuanceDigests } from "../../src/lib/server/providers/poyo/seedance-frame-calibrations";
import { g14cTextFrameIssuers } from "../../src/lib/server/providers/poyo/text-frame-calibrations";
import { videoQueueRowFor as serverRow } from "../../src/lib/server/providers/poyo/video-queue";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import { sameQueueKey, type VideoQueueRow } from "../../src/lib/shared/media-catalog/queue-row";
import { videoQueueRowFor as composerRow } from "../../src/lib/shared/media-catalog/video-queue";
import { checkClientHeadroom } from "./client-headroom";
import {
	offersSeedanceQualificationFrame,
	seedanceQualificationKey,
	seedanceQualificationRatios,
} from "./seedance-qualification";

async function prepare(root: string, tree: string) {
	if ((await readdir(root)).length) throw new Error("The fixture build directory is not empty.");
	const key = seedanceQualificationKey;
	const rows = deriveRows();
	const source = rows.find(({ model }) => model === key.model);
	const published = queueProjection(rows).rows.find((row) => sameQueueKey(row.key, key));
	const expectedServer = published ? (shippedRow(published) as VideoQueueRow) : null;
	const expectedComposer = expectedServer ? projectComposerRow(expectedServer) : null;
	const currentServer = serverRow(key);
	const currentComposer = composerRow(key);
	if (
		canonicalJson(expectedServer) !== canonicalJson(currentServer ?? null) ||
		canonicalJson(expectedComposer) !== canonicalJson(currentComposer ?? null)
	)
		throw new Error("The checked-in Seedance projections disagree with the current derivation.");

	const candidate = published && source ? seedanceFrameCandidate(source) : undefined;
	const widened = g14cTextFrameIssuers.some(
		(issuer) => issuer.model === key.model && issuer.digest === currentServer?.contract,
	);
	const issued =
		widened || (candidate !== undefined && seedanceFrameIssuanceDigests.includes(candidate));
	for (const ratio of seedanceQualificationRatios) {
		if (
			offersSeedanceQualificationFrame(currentServer, ratio) !== issued ||
			offersSeedanceQualificationFrame(currentComposer, ratio) !== issued
		)
			throw new Error(`The Seedance 1080p ${ratio} projection disagrees with qualification.`);
	}
	if (widened) {
		await checkClientHeadroom(process.cwd(), "Seedance");
		return "production";
	}
	if (!candidate) {
		await checkClientHeadroom(process.cwd(), "Seedance");
		console.log("No exact Seedance two-cell candidate. Check both holds on the existing build.");
		return "held";
	}
	if (issued) {
		if (currentServer?.contract !== candidate)
			throw new Error(
				"The qualified Seedance candidate is missing from the production projection.",
			);
		await checkClientHeadroom(process.cwd(), "Seedance");
		console.log(`Use the existing production build for Seedance candidate ${candidate}.`);
		return "production";
	}

	const archive = Bun.spawn(["git", "archive", tree], { stdout: "pipe", stderr: "inherit" });
	const extract = Bun.spawn(["tar", "-x", "-C", root], {
		stdin: archive.stdout,
		stdout: "inherit",
		stderr: "inherit",
	});
	const [archiveStatus, extractStatus] = await Promise.all([archive.exited, extract.exited]);
	if (archiveStatus || extractStatus) throw new Error("Cannot extract fixture checkout.");

	await appendFile(
		join(root, "src/lib/server/providers/poyo/seedance-frame-calibrations.ts"),
		`\nseedanceFrameIssuanceDigests.push(${JSON.stringify(candidate)});\n`,
	);
	await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");
	for (const args of [["scripts/media-catalog/derive.ts"], ["run", "prepare"], ["run", "build"]]) {
		const command = Bun.spawn([process.execPath, ...args], {
			cwd: root,
			stdout: "inherit",
			stderr: "inherit",
		});
		if (await command.exited) throw new Error(`Fixture build failed during ${args.join(" ")}.`);
	}
	await checkClientHeadroom(root, "Seedance");
	return "fixture";
}

const [destination, tree = "HEAD"] = Bun.argv.slice(2);
if (!destination)
	throw new Error("Provide an empty temporary directory for the Seedance fixture build.");
const root = resolve(destination);
const mode = await prepare(root, tree);
await writeFile(
	join(root, "seedance-qualification-mode"),
	`${mode}
`,
);
