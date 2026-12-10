// Uploads 2 W1. Run with Bun, optionally using --standalone to omit Gallery contention.
// Each WAV-BUDGET line records a case. In wav-budget-figures.json keep the hosted run
// {id, head, bun} and runners keyed by platform-arch, each mapping cases to raw peakBytes.
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pcmFormat, pcmSamples, wave } from "../../tests/fixtures/audio/wav";
import type { measure } from "../gallery/measure-save";
import figures from "./wav-budget-figures.json";
import {
	candidateCeilingMiB,
	checkWavBudget,
	deriveWavCeilings,
	MiB,
	type WavCase,
	wavCase,
	wavSizes,
} from "./wav-budgets";
import { measureWavPreparation, type WavPreparationMeasurement } from "./wav-preparation";

const prefix = "WAV-BUDGET ";
const runner = { platform: process.platform, arch: process.arch, bun: Bun.version };
type Measurement = { name: WavCase; peakBytes: number; elapsedMs: number };

async function isolated(script: string, ...args: string[]) {
	// Fork from a small shell so Linux does not inherit the fixture author's high-water RSS.
	const child = Bun.spawn(
		["sh", "-c", '"$@"; exit $?', "sh", process.execPath, join(import.meta.dir, script), ...args],
		{ stdout: "pipe", stderr: "pipe" },
	);
	const [stdout, stderr, status] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);
	if (status !== 0)
		throw new Error(`The W1 measurement process exited ${status}: ${stderr.trim()}`);
	return stdout.trim();
}

async function report(
	name: WavCase,
	peakBytes: number,
	result: WavPreparationMeasurement,
	ceilings: ReturnType<typeof deriveWavCeilings>,
	details: Record<string, unknown> = {},
): Promise<Measurement> {
	const line =
		prefix +
		JSON.stringify({
			case: name,
			runner,
			...result,
			...details,
			peakBytes,
			peakMiB: Math.ceil(peakBytes / MiB),
			candidateCeilingMiB: candidateCeilingMiB(peakBytes),
			qualifiedCeilingMiB: ceilings?.[name] ?? null,
		});
	console.log(line);
	if (process.env.GITHUB_STEP_SUMMARY)
		await appendFile(process.env.GITHUB_STEP_SUMMARY, `\n\`\`\`\n${line}\n\`\`\`\n`);
	return { name, peakBytes, elapsedMs: result.elapsedMs };
}

async function measureCombined(path: string) {
	const { generateGalleryBounds } = await import("../../tests/fixtures/gallery-bounds");
	const bounds = await generateGalleryBounds(["png67", "adam7at67"]);
	try {
		const { png67, adam7at67 } = bounds.files;
		const line = await isolated(
			"../gallery/measure-save.ts",
			"combined-wav",
			"8k",
			png67.path,
			adam7at67.path,
			png67.path,
			path,
		);
		const galleryPrefix = "GALLERY-BUDGET ";
		if (!line.startsWith(galleryPrefix)) throw new Error("Missing D5 combined figures.");
		return JSON.parse(line.slice(galleryPrefix.length)) as Awaited<ReturnType<typeof measure>>;
	} finally {
		await bounds.remove();
	}
}

async function measureAll(standalone: boolean) {
	// Use the video Save harness's separate, checked RSS-unit calibration. Its touched
	// pages must stay outside the measured process for these smaller standalone cases.
	const unit = await isolated("../gallery/measure-video-save.ts", "--calibrate");
	if (unit !== "1" && unit !== "1024") throw new Error("Invalid maxRSS unit.");
	const ceilings = deriveWavCeilings(figures);
	const directory = await mkdtemp(join(tmpdir(), "siluet-w1-measure-"));
	const path = join(directory, "fixture.wav");
	const measurements: Measurement[] = [];
	try {
		const format = pcmFormat({ size: 40, rate: 48_000, bits: 24, channels: 2, mask: 3 });
		const data = pcmSamples(15 * 48_000, 2, 24);
		for (const size of wavSizes) {
			// Keep the maximum sample workload fixed. An opaque, resident chunk grows the attachment.
			const padding = Buffer.alloc(size - (36 + format.length + data.length), 0x53);
			await writeFile(
				path,
				wave([
					["fmt ", format],
					["JUNK", padding],
					["data", data],
				]),
				{
					mode: 0o600,
				},
			);
			for (const clean of [true, false]) {
				const result = JSON.parse(
					await isolated(
						"measure-wav.ts",
						"--prepare",
						path,
						String(size),
						clean ? "clean" : "original",
						unit,
					),
				) as WavPreparationMeasurement & { peakBytes: number };
				const { peakBytes, ...prepared } = result;
				measurements.push(await report(wavCase(clean, size), peakBytes, prepared, ceilings));
			}
		}
		if (!standalone) {
			const combined = await measureCombined(path);
			if (!combined.wav) throw new Error("Missing W1 preparation in the D5 combined run.");
			measurements.push(
				await report("combined", combined.maxRSS.after, combined.wav, ceilings, {
					concurrency: combined.concurrency,
					outcomes: combined.outcomes,
					stagesMs: combined.stagesMs,
				}),
			);
			if (
				combined.outcomes.join() !== "saved,saved,read,read,read,read,prepared" ||
				combined.concurrency?.transfers !== 2 ||
				combined.concurrency.verifications !== 1 ||
				combined.concurrency.reads !== 2 ||
				!combined.concurrency.overlapped ||
				!combined.concurrency.wavDuringVerify
			) {
				throw new Error("The D5 workload did not complete with concurrent W1 preparation.");
			}
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
	for (const { name, peakBytes, elapsedMs } of measurements)
		checkWavBudget(name, peakBytes, elapsedMs, ceilings);
}

if (import.meta.main) {
	const [mode, path, sizeArg, cleaning, unit] = Bun.argv.slice(2);
	if (mode === "--prepare") {
		const size = wavSizes.find((bytes) => String(bytes) === sizeArg);
		if (
			!path ||
			!size ||
			(cleaning !== "clean" && cleaning !== "original") ||
			(unit !== "1" && unit !== "1024")
		)
			throw new Error("Invalid W1 child arguments.");
		const result = await measureWavPreparation(path, size, cleaning === "clean");
		console.log(
			JSON.stringify({ ...result, peakBytes: process.resourceUsage().maxRSS * Number(unit) }),
		);
	} else if (mode === undefined || mode === "--standalone") {
		await measureAll(mode === "--standalone");
	} else {
		throw new Error("Run measure-wav.ts with no arguments or --standalone.");
	}
}
