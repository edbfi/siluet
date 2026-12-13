// Uploads 2 W1. WAV-ROUTE-BUDGET lines calibrate both Linux architectures. Apple Silicon checks the ceilings at release.
// wav-route-budget-figures.json records scope, hosted run {id, head, bun}, and
// runners keyed by platform-arch, each mapping cases to raw listener peakBytes.
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pcmFormat, pcmSamples, wave } from "../../tests/fixtures/audio/wav";
import { generateGalleryBounds } from "../../tests/fixtures/gallery-bounds";
import type { GalleryPaths } from "./wav-budget-server";
import {
	candidateCeilingMiB,
	checkWavBudget,
	deriveWavRouteCeilings,
	MiB,
	type WavCase,
	wavCase,
	wavRouteScope,
	wavSizes,
} from "./wav-budgets";
import type { WavRouteMeasurement } from "./wav-route";
import figures from "./wav-route-budget-figures.json";

const runner = { platform: process.platform, arch: process.arch, bun: Bun.version };

async function isolated(script: string, ...args: string[]) {
	// Have the small shell fork a new Bun process. An exec in the first child can
	// carry the fixture author's resident pages into maxRSS on Linux.
	const child = Bun.spawn(
		["sh", "-c", '"$@"; exit $?', "sh", process.execPath, join(import.meta.dir, script), ...args],
		{ stdout: "pipe", stderr: "inherit" },
	);
	const [stdout, status] = await Promise.all([new Response(child.stdout).text(), child.exited]);
	if (status !== 0) throw new Error(`The W1 ${script} process exited ${status}.`);
	return stdout.trim();
}

async function measureAll(build: string, standalone: boolean) {
	const unit = await isolated("../gallery/measure-video-save.ts", "--calibrate");
	if (unit !== "1" && unit !== "1024") throw new Error("Invalid maxRSS unit.");
	const ceilings = deriveWavRouteCeilings(figures);
	const directory = await mkdtemp(join(tmpdir(), "siluet-w1-measure-"));
	const path = join(directory, "fixture.wav");
	const measurements: { name: WavCase; peakBytes: number; elapsedMs: number }[] = [];
	async function measure(
		name: WavCase,
		size: (typeof wavSizes)[number],
		clean: boolean,
		gallery?: GalleryPaths,
	) {
		const result = JSON.parse(
			await isolated(
				"wav-route.ts",
				build,
				join(directory, name),
				path,
				String(size),
				clean ? "clean" : "original",
				unit,
				...(gallery ?? []),
			),
		) as WavRouteMeasurement;
		const line =
			"WAV-ROUTE-BUDGET " +
			JSON.stringify({
				scope: wavRouteScope,
				case: name,
				runner,
				...result,
				peakMiB: Math.ceil(result.peakBytes / MiB),
				candidateCeilingMiB: candidateCeilingMiB(result.peakBytes),
				qualifiedCeilingMiB: ceilings?.[name] ?? null,
			});
		console.log(line);
		if (process.env.GITHUB_STEP_SUMMARY)
			await appendFile(process.env.GITHUB_STEP_SUMMARY, `\n\`\`\`\n${line}\n\`\`\`\n`);
		if (gallery) {
			const measured = result.gallery;
			if (
				measured?.outcomes.join() !== "saved,saved,read,read,read,read,prepared" ||
				measured.concurrency.transfers !== 2 ||
				measured.concurrency.verifications !== 1 ||
				measured.concurrency.reads !== 2 ||
				!measured.concurrency.overlapped ||
				!measured.concurrency.preparedDuringVerify
			)
				throw new Error(
					"The W1 scratch commit did not finish during D5 verification and both reads.",
				);
		}
		measurements.push({ name, peakBytes: result.peakBytes, elapsedMs: result.elapsedMs });
	}

	try {
		const format = pcmFormat({ size: 40, rate: 48_000, bits: 24, channels: 2, mask: 3 });
		const data = pcmSamples(15 * 48_000, 2, 24);
		for (const size of wavSizes) {
			// Keep the maximum sample workload fixed. An opaque chunk grows the attachment.
			const padding = Buffer.alloc(size - (36 + format.length + data.length), 0x53);
			await writeFile(
				path,
				wave([
					["fmt ", format],
					["JUNK", padding],
					["data", data],
				]),
				{ mode: 0o600 },
			);
			for (const clean of [true, false]) await measure(wavCase(clean, size), size, clean);
		}
		if (!standalone) {
			const bounds = await generateGalleryBounds(["png67", "adam7at67"]);
			try {
				const { png67, adam7at67 } = bounds.files;
				await measure("combined", wavSizes[2], true, [png67.path, adam7at67.path, png67.path]);
			} finally {
				await bounds.remove();
			}
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
	for (const { name, peakBytes, elapsedMs } of measurements)
		checkWavBudget(name, peakBytes, elapsedMs, ceilings);
}

if (import.meta.main) {
	const [build, mode] = Bun.argv.slice(2);
	if (!build || (mode !== undefined && mode !== "--standalone"))
		throw new Error(
			"Pass the isolated W1 route budget build directory and optionally --standalone.",
		);
	await measureAll(resolve(build), mode === "--standalone");
}
