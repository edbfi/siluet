// Run with `bun scripts/gallery/measure-video-save.ts [--seedance | --m8a]`. Creates a 64 MiB fixture in a
// temporary directory and runs the transfer and verifier in a fresh Bun process.
import { appendFile, mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	seedanceFrameBudget,
	seedanceFrameCalibrations,
} from "../../src/lib/server/providers/poyo/seedance-frame-calibrations";
import { seedanceFrameAllowances } from "../../src/lib/server/providers/poyo/seedance-frame-qualification";
import type { Transport } from "../../src/lib/server/services/gallery/download";
import {
	widescreenTransferBytes,
	withWidescreenTransferFixture,
} from "../../tests/fixtures/video/h3-max-widescreen";

import {
	type SeedanceFixtureRatio,
	seedanceTransferBytes,
	withSeedanceTransferFixture,
} from "../../tests/fixtures/video/seedance-2-frames";

const MiB = 1024 * 1024;
// D6, PR #134 run 47816653188 (Bun 1.4.5). Linux arm64 peaked at 67 MiB and
// macOS arm64 at 30 MiB. Round 1.5 times the higher peak up to a 32 MiB increment.
const h3BudgetMiB = 128;
const prefix = "GALLERY-VIDEO-BUDGET ";
const seedancePrefix = "GALLERY-SEEDANCE-VIDEO-BUDGET ";
const peak = () => process.resourceUsage().maxRSS;

export function calibrate() {
	const before = peak();
	const buffer = new Uint8Array(64 * MiB);
	for (let offset = 0; offset < buffer.length; offset += 4096) buffer[offset] = 1;
	const after = peak();
	const unit = after - before > buffer.length / 2 ? 1 : 1024;
	const growth = (after - before) * unit;
	if (growth < 32 * MiB || growth >= 128 * MiB)
		throw new Error("Cannot establish the runner's maxRSS unit.");
	return unit;
}

async function movieBytes(path: string) {
	const file = await open(path, "r");
	try {
		const headers = Buffer.alloc(40);
		const { bytesRead } = await file.read(headers, 0, headers.length, 0);
		// This fixture has a 32-byte ftyp immediately followed by moov.
		if (
			bytesRead !== headers.length ||
			headers.readUInt32BE(0) !== 32 ||
			headers.toString("ascii", 4, 8) !== "ftyp" ||
			headers.toString("ascii", 36, 40) !== "moov"
		)
			throw new Error("Unexpected widescreen fixture layout.");
		return headers.readUInt32BE(32);
	} finally {
		await file.close();
	}
}

async function measure(path: string, unit: 1 | 1024, ratio?: SeedanceFixtureRatio) {
	const { downloadVideo } = await import("../../src/lib/server/services/video-media/download");
	const { verifyVideoFile } = await import(
		"../../src/lib/server/services/video-media/verify-video"
	);
	const { h3MaxWidescreenAllowance } = await import(
		"../../src/lib/server/services/video-media/limits"
	);
	const directory = await mkdtemp(join(tmpdir(), "siluet-video-measure-"));
	const downloaded = join(directory, "download.mp4");
	try {
		const fixture = Bun.file(path);
		const fixtureSize = ratio ? seedanceTransferBytes : widescreenTransferBytes;
		if (fixture.size !== fixtureSize) throw new Error("Expected an exact 64 MiB MP4.");
		const moovBytes = await movieBytes(path);
		if (moovBytes <= 8 || moovBytes > 4 * MiB) throw new Error("Invalid fixture movie box.");
		const transport: Transport = {
			resolve: async () => "93.184.216.34",
			request: async () =>
				new Response(fixture.stream(), { headers: { "content-length": String(fixture.size) } }),
		};
		const before = peak() * unit;
		const start = performance.now();
		const transfer = await downloadVideo(
			{ url: "https://images.example.org/video.mp4", fallback: null },
			downloaded,
			transport,
		);
		const downloadEnd = performance.now();
		const downloadPeak = peak() * unit;
		if (transfer.size !== fixture.size) throw new Error("The complete fixture was not downloaded.");
		const frame = ratio
			? seedanceFrameAllowances[ratio]
			: ({
					id: h3MaxWidescreenAllowance,
					width: 2200,
					height: 942,
				} as const);
		const video = await verifyVideoFile(downloaded, 15, frame.id);
		const verifyEnd = performance.now();
		const after = peak() * unit;
		if (
			video.width !== frame.width ||
			video.height !== frame.height ||
			video.duration !== 15 ||
			video.tracks.length !== 2 ||
			video.tracks[0]?.type !== "video" ||
			video.tracks[0].samples !== 360 ||
			video.tracks[1]?.type !== "audio" ||
			video.tracks[1].samples !== 705
		)
			throw new Error("Unexpected verified video dimensions, duration or sample counts.");
		const peakMiB = Math.ceil(after / MiB);
		return {
			runner: { platform: process.platform, arch: process.arch, bun: Bun.version },
			fixture: {
				...transfer,
				moovBytes,
				video,
				...(ratio && {
					encoding: {
						video: "AVC Constrained Baseline Level 4.0, 24 fps, 8-bit 4:2:0",
						audio: "AAC-LC, 48 kHz",
						colour: "Limited range, BT.709 matrix, unspecified primaries and transfer in SPS",
					},
				}),
			},
			maxRSS: { unit, before, downloadPeak, after },
			peakMiB,
			stagesMs: {
				download: Math.round(downloadEnd - start),
				verify: Math.round(verifyEnd - downloadEnd),
				total: Math.round(verifyEnd - start),
			},
		};
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

export async function isolated(script: string, ...args: string[]) {
	// Linux can pass a spawning process's high-water RSS into a child. This small shell forks
	// instead of replacing itself, like the image budget harness. Calibration touches memory
	// in its own child so it cannot hide the transfer and verifier's peak.
	const child = Bun.spawn(["sh", "-c", '"$@"; exit $?', "sh", process.execPath, script, ...args], {
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, status] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);
	if (status !== 0) throw new Error(`The video budget child exited ${status}: ${stderr.trim()}`);
	return stdout.trim();
}

export async function report(line: string) {
	console.log(line);
	const summary = process.env.GITHUB_STEP_SUMMARY;
	if (summary)
		await appendFile(
			summary,
			`
\`\`\`
${line}
\`\`\`
`,
		);
}

/** Identify the candidate being measured and the issued ceiling protecting stored jobs. */
export function seedanceMeasurementTerms(
	digest: string | null,
	calibrations = seedanceFrameCalibrations,
) {
	const calibration = calibrations.at(-1);
	return {
		digest,
		budgetDigest: calibration?.digest ?? null,
		budgetMiB: calibration ? seedanceFrameBudget(calibration) : null,
	};
}

async function measureSeedance() {
	const [{ deriveRows }, { seedanceFrameCandidate }] = await Promise.all([
		import("../media-catalog/derive"),
		import("../media-catalog/queue-build"),
	]);
	const row = deriveRows().find(({ model }) => model === "seedance-2");
	const terms = seedanceMeasurementTerms((row && seedanceFrameCandidate(row)) ?? null);
	const { budgetMiB } = terms;
	const unit = await isolated(import.meta.path, "--calibrate");
	for (const ratio of ["4:3", "3:4"] as const) {
		const result = await withSeedanceTransferFixture(ratio, (path) =>
			isolated(import.meta.path, "--measure", path, unit, ratio),
		);
		const observed: Awaited<ReturnType<typeof measure>> = JSON.parse(result);
		await report(seedancePrefix + JSON.stringify({ ratio, ...terms, ...observed }));
		if (budgetMiB !== null && observed.peakMiB > budgetMiB)
			throw new Error(
				`Seedance ${ratio} transfer and verification exceeded its ${budgetMiB} MiB budget.`,
			);
	}
}

if (import.meta.main) {
	const [mode, path, unit, parameter] = Bun.argv.slice(2);
	if (mode === "--calibrate") {
		console.log(calibrate());
	} else if (mode === "--measure" && path && (unit === "1" || unit === "1024")) {
		const ratio = parameter;
		if (ratio !== undefined && ratio !== "4:3" && ratio !== "3:4")
			throw new Error("Unknown Seedance frame orientation.");
		console.log(JSON.stringify(await measure(path, unit === "1" ? 1 : 1024, ratio)));
	} else if (mode === "--m8a") {
		const { measureM8a } = await import("./measure-m8a");
		await measureM8a(import.meta.path);
	} else if (
		mode === "--measure-m8a" &&
		path &&
		(unit === "1" || unit === "1024") &&
		parameter === "30"
	) {
		const { measureTransfer } = await import("./measure-transfer");
		const { saveProfile } = await import("../../src/lib/server/services/video-media/limits");
		const observed = await measureTransfer(path, Number(unit), saveProfile(Number(parameter)));
		console.log(JSON.stringify({ pid: process.pid, ...observed }));
	} else if (mode === "--seedance") {
		await measureSeedance();
	} else if (mode === undefined) {
		const unit = await isolated(import.meta.path, "--calibrate");
		const result = await withWidescreenTransferFixture(({ path }) =>
			isolated(import.meta.path, "--measure", path, unit),
		);
		const observed: Awaited<ReturnType<typeof measure>> = JSON.parse(result);
		if (observed.peakMiB > h3BudgetMiB)
			throw new Error(
				`H3 Max widescreen Save reached ${observed.peakMiB} MiB RSS, above the ${h3BudgetMiB} MiB ceiling.`,
			);
		await report(prefix + JSON.stringify({ ...observed, budgetMiB: h3BudgetMiB }));
	} else {
		throw new Error("Run measure-video-save.ts with no arguments, --seedance or --m8a.");
	}
}
