import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rssCeilingsMiB } from "../../src/lib/server/services/gallery/budgets";
import { maxLocalGifBytes } from "../../src/lib/shared/media-staging/limits";
import { boundGif, gifBoundCases } from "../../tests/fixtures/bria-gif-bounds";
import { generateGalleryBounds } from "../../tests/fixtures/gallery-bounds";
import type { measure, Scenario } from "./measure-save";

const harness = join(import.meta.dir, "measure-save.ts");
const ceilingMiB = rssCeilingsMiB.combined;
type Measurement = Awaited<ReturnType<typeof measure>>;
type Mode = "cleaned" | "original";

async function isolated(scenario: Scenario, mode: Mode, paths: string[]) {
	// The shell forks the harness after exec, so it cannot inherit the fixture encoder's peak.
	const child = Bun.spawn(
		[
			"sh",
			"-c",
			'"$@"; exit $?',
			"sh",
			process.execPath,
			harness,
			scenario,
			"8k",
			`--gif-${mode}`,
			...paths,
		],
		{
			stdout: "pipe",
			stderr: "inherit",
			env: { ...process.env, GITHUB_STEP_SUMMARY: undefined },
		},
	);
	const output = await new Response(child.stdout).text();
	if ((await child.exited) !== 0 || !output.startsWith("GALLERY-BUDGET ")) {
		throw new Error(`The ${scenario} ${mode} GIF measurement failed.`);
	}
	return JSON.parse(output.slice("GALLERY-BUDGET ".length)) as Measurement;
}

const head = process.env.GITHUB_SHA ?? (await Bun.$`git rev-parse HEAD`.quiet()).text().trim();
async function report(
	mode: Mode,
	sample: {
		name: string;
		width: number;
		height: number;
		encodedBytes: number;
		metadataBytes: number;
		interlaced: boolean;
	},
	measurement: Measurement,
) {
	const line = `BRIA-GIF-BUDGET ${JSON.stringify({
		head,
		runnerName: process.env.RUNNER_NAME,
		mode,
		codec: "GIF/LZW",
		...sample,
		ceilingMiB,
		...measurement,
	})}`;
	console.log(line);
	if (process.env.GITHUB_STEP_SUMMARY)
		await appendFile(process.env.GITHUB_STEP_SUMMARY, `\n\`\`\`\n${line}\n\`\`\`\n`);
}

const directory = await mkdtemp(join(tmpdir(), "siluet-bria-gif-bounds-"));
try {
	const samples = [];
	for (const shape of gifBoundCases) {
		const input = boundGif(shape);
		if (input.length > maxLocalGifBytes || maxLocalGifBytes - input.length > 40 * 1024)
			throw new Error("The generated GIF missed its encoded size target.");
		const path = join(directory, `${shape.name}.gif`);
		await Bun.write(path, input);
		samples.push({ ...shape, path, encodedBytes: input.length, metadataBytes: shape.comments });
	}
	const modes = ["cleaned", "original"] as const;
	for (const mode of modes) {
		for (const { path, comments: _comments, ...sample } of samples) {
			const measured = await isolated("prepare", mode, [path]);
			await report(mode, sample, measured);
			if (measured.outcomes[0] !== "prepared" || measured.stagesMs.cleanup > 30_000)
				throw new Error("GIF preparation missed its deadline.");
		}
	}
	if (!process.argv.includes("--prepare-only")) {
		const bounds = await generateGalleryBounds(["png67", "adam7at67"]);
		try {
			const { png67, adam7at67 } = bounds.files;
			for (const mode of modes) {
				for (const { path, comments: _comments, ...sample } of samples) {
					const measured = await isolated("combined", mode, [
						png67.path,
						adam7at67.path,
						png67.path,
						path,
					]);
					await report(mode, sample, measured);
					if (
						measured.peakMiB > ceilingMiB ||
						measured.stagesMs.cleanup > 30_000 ||
						measured.decodeOverlap?.sample?.processing !== 2 ||
						measured.decodeOverlap.sample.heldReads !== 2 ||
						measured.concurrency?.transfers !== 2 ||
						measured.concurrency.verifications !== 1 ||
						!measured.concurrency.overlapped ||
						measured.outcomes.join() !== "saved,saved,read,read,read,read,prepared"
					)
						throw new Error("GIF preparation missed the combined Gallery limits.");
				}
			}
		} finally {
			await bounds.remove();
		}
	}
} finally {
	await rm(directory, { recursive: true, force: true });
}
