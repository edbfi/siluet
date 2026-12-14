// Run each Uploads 2 M1a or M2 (--audio) scenario in a fresh process. Author fixtures in the parent
// so allocations for the sample tables and media do not appear in the peak.
import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mp4PreparationMilliseconds } from "../../src/lib/server/services/video-media/limits";
import { prepareMp4 } from "../../src/lib/server/services/video-media/prepare-mp4";
import { mp4BudgetCases, writeMp4BudgetFixture } from "../../tests/fixtures/video/m1-mp4-bounds";
import audioFigures from "./m2-mp4-budget-figures.json";
import combinedFigures from "./s2-mp4-budget-figures.json";
import type { WavRouteMeasurement } from "./wav-route";

const MiB = 1024 * 1024;
const peak = () => process.resourceUsage().maxRSS;
const args = Bun.argv.slice(2);
const audio = args.includes("--audio");
if (audio) args.splice(args.indexOf("--audio"), 1);

function calibrate() {
	const before = peak();
	const probe = new Uint8Array(64 * MiB);
	for (let i = 0; i < probe.length; i += 4096) probe[i] = 1;
	const delta = peak() - before;
	const unit = delta > probe.length / 2 ? 1 : 1024;
	if (delta * unit < 32 * MiB || delta * unit >= 128 * MiB)
		throw new Error("Cannot establish the runner's maxRSS unit.");
	return unit;
}

async function isolated(script: string, ...args: string[]) {
	if (audio) args.push("--audio");
	// A shell that forks prevents the parent's high-water RSS from carrying into Bun on Linux.
	const child = Bun.spawn(["sh", "-c", '"$@"; exit $?', "sh", process.execPath, script, ...args], {
		stdout: "pipe",
		stderr: "inherit",
	});
	const result = await new Response(child.stdout).text();
	if ((await child.exited) !== 0) throw new Error("The MP4 budget child failed.");
	return result.trim();
}

async function measure(path: string, output: string, unit: number) {
	const before = peak() * unit;
	const start = performance.now();
	const { bytes, duration, tracks } = await prepareMp4(path, {
		cleanedPath: output,
		...(audio && { audio: true }),
	});
	const milliseconds = Math.ceil(performance.now() - start);
	if (
		tracks[0]?.type !== "video" ||
		tracks.length !== (audio ? 2 : 1) ||
		(audio && tracks[1].type !== "audio")
	)
		throw new Error("Unexpected MP4 measurement tracks.");
	return {
		bytes,
		duration,
		samples: tracks[0].samples,
		...(audio && { audioSamples: tracks[1].samples }),
		rssBefore: before,
		peakRss: peak() * unit,
		milliseconds,
	};
}

async function report(record: unknown) {
	const label = audio ? "MP4-AUDIO-PREPARATION-BUDGET" : "MP4-PREPARATION-BUDGET";
	const line = `${label} ${JSON.stringify(record)}`;
	console.log(line);
	const summary = process.env.GITHUB_STEP_SUMMARY;
	if (summary) await appendFile(summary, `\n\`\`\`\n${line}\n\`\`\`\n`);
}

async function runCases(ceilings: ReadonlyMap<string, number> | null) {
	const unit = await isolated(import.meta.path, "--calibrate");
	const directory = await mkdtemp(join(tmpdir(), "siluet-mp4-bounds-"));
	const fixedPeaks: number[] = [];
	try {
		for (const [name, dimensions] of Object.entries(mp4BudgetCases)) {
			const source = join(directory, `${name}.mp4`);
			const output = join(directory, `${name}-prepared.mp4`);
			const fixture = await writeMp4BudgetFixture(source, dimensions, audio);
			const observation: Awaited<ReturnType<typeof measure>> = JSON.parse(
				await isolated(import.meta.path, "--measure", source, output, unit),
			);
			const ceilingMiB = ceilings?.get(name) ?? null;
			await report({
				name,
				ceilingMiB,
				runnerCeilingCandidateMiB: Math.ceil((1.5 * observation.peakRss) / (32 * MiB)) * 32,
				runner: { platform: process.platform, arch: process.arch, bun: Bun.version },
				fixture,
				...observation,
			});
			if (
				observation.milliseconds > mp4PreparationMilliseconds ||
				observation.samples !== fixture.samples ||
				observation.audioSamples !== fixture.audioSamples ||
				observation.bytes < fixture.mediaBytes ||
				observation.bytes >= fixture.attached
			)
				throw new Error(`The ${name} case missed its measured bounds.`);
			if (ceilingMiB !== null && observation.peakRss > ceilingMiB * MiB)
				throw new Error(`The ${name} case exceeded the ${ceilingMiB} MiB peak RSS ceiling.`);
			if (!dimensions.fullTables) fixedPeaks.push(observation.peakRss);
			await rm(source);
			await rm(output);
		}
		const fixedWorkloadSpread = Math.max(...fixedPeaks) - Math.min(...fixedPeaks);
		// Allow one pair of maximum-sized sample buffers for fresh-process RSS noise.
		// This still catches a whole-file buffer that grows from 15 MB to 60 MB.
		if (fixedWorkloadSpread > 16 * MiB) throw new Error("MP4 peak RSS grew with the payload.");
		await report({ fixedWorkloadSpread });
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

// Use the largest A/V preparation, including audio tables. Keep fixture creation
// outside the measured listener and the process that launches it.
async function combined(build: string) {
	const unit = await isolated(import.meta.path, "--calibrate");
	const { generateGalleryBounds } = await import("../../tests/fixtures/gallery-bounds");
	const { candidateCeilingMiB, checkWavBudget, combinedMp4Scope, deriveMp4CombinedCeiling } =
		await import("./wav-budgets");
	const ceilings = deriveMp4CombinedCeiling(combinedFigures);
	const directory = await mkdtemp(join(tmpdir(), "siluet-mp4-combined-"));
	try {
		const source = join(directory, "maximum.mp4");
		const fixture = await writeMp4BudgetFixture(source, mp4BudgetCases.maximum, true);
		const bounds = await generateGalleryBounds(["png67", "adam7at67"]);
		try {
			const { png67, adam7at67 } = bounds.files;
			const result: WavRouteMeasurement = JSON.parse(
				await isolated(
					join(import.meta.dir, "wav-route.ts"),
					resolve(build),
					join(directory, "studio"),
					source,
					"--mp4",
					"clean",
					unit,
					png67.path,
					adam7at67.path,
					png67.path,
				),
			);
			await report({
				scope: combinedMp4Scope,
				qualifiedCeilingMiB: ceilings.combined,
				name: "combined",
				runner: { platform: process.platform, arch: process.arch, bun: Bun.version },
				fixture,
				...result,
				runnerCeilingCandidateMiB: candidateCeilingMiB(result.peakBytes),
			});
			if (!result.withinSendLimit || result.preparedBytes < fixture.mediaBytes)
				throw new Error("The combined MP4 preparation missed its measured bounds.");
			checkWavBudget("combined", result.peakBytes, result.elapsedMs, ceilings);
		} finally {
			await bounds.remove();
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

const [mode, path, output, unit] = args;
function parseCeilings(entries: unknown) {
	if (!entries || typeof entries !== "object" || Array.isArray(entries))
		throw new Error("Provide an MP4 peak RSS ceiling in MiB for each measured case.");
	const ceilings = new Map<string, number>();
	for (const [name, ceiling] of Object.entries(entries)) {
		if (
			!Object.hasOwn(mp4BudgetCases, name) ||
			typeof ceiling !== "number" ||
			ceiling <= 0 ||
			ceiling % 32 !== 0 ||
			!Number.isSafeInteger(ceiling * MiB)
		)
			throw new Error(`Invalid MP4 peak RSS ceiling for ${name}.`);
		ceilings.set(name, ceiling);
	}
	for (const name of Object.keys(mp4BudgetCases))
		if (!ceilings.has(name)) throw new Error(`Missing MP4 peak RSS ceiling for ${name}.`);
	return ceilings;
}

if (mode === "--calibrate" && args.length === 1) console.log(calibrate());
else if (mode === "--measure" && args.length === 4 && (unit === "1" || unit === "1024"))
	console.log(JSON.stringify(await measure(path, output, Number(unit))));
else if (mode === "--combined" && args.length === 2 && !audio) await combined(path);
else if (mode === "--record" && args.length === 1) await runCases(null);
else if (mode === "--hosted" && args.length === 1) {
	if (audio) {
		const { deriveMp4AudioCeilings } = await import("./wav-budgets");
		await runCases(parseCeilings(deriveMp4AudioCeilings(audioFigures)));
	} else {
		const value = process.env.MP4_RSS_MIB;
		await runCases(value ? parseCeilings(JSON.parse(value)) : null);
		if (!value) throw new Error("Set MP4_RSS_MIB from the recorded calibration to qualify.");
	}
} else throw new Error("Use measure-mp4.ts --record [--audio] for local measurement.");
