import { createHash } from "node:crypto";
import { appendFile, readFile } from "node:fs/promises";
import { textFrameBudget } from "../../src/lib/server/providers/poyo/text-frame-calibrations";
import { videoQueueRowFor } from "../../src/lib/server/providers/poyo/video-queue";
import { happyWanCandidateFor } from "../../src/lib/server/providers/toapis/video/happywan";
import { toapisVideoQueueRowFor } from "../../src/lib/server/providers/toapis/video-rows";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import { happyWanDimensions } from "../../src/lib/shared/media-catalog/happywan";
import type { writeTextFrameClip } from "../../tests/fixtures/video/text-frame-mp4";
import { report } from "./measure-video-save";
import { runner, type Scenario } from "./text-frame-measurement";

const provider = process.env.SILUET_HAPPYWAN_PROVIDER ?? "toapis";
if (provider !== "toapis" && provider !== "poyo")
	throw new Error("Unknown HappyWan control provider.");
export const happyWanControlKey =
	provider === "poyo"
		? ({
				provider: "poyo",
				model: "happywan",
				route: "POST /api/generate/submit",
				operation: "text-to-video",
			} as const)
		: ({
				provider: "toapis",
				model: "happywan",
				route: "POST /v1/videos/generations",
				operation: "text-to-video",
			} as const);

// GALLERY-HAPPYWAN, attempt 1, Bun 1.4.5, 24dbc01a190fc35ae3759cb1fde8483d707532f4.
// https://github.com/edbfi/siluet/actions/runs/49123617746
// Linux verifier maxima across four clips (arm64 control and x64 square).
// Save and both delivery workloads use the same 46 s AVC control.
// The measured descriptor predates rule 2 and Smart duration. Pin the current row separately.
const calibrationDigest = "4c103db123e7b8eacb3930b1979c4cb2d9850d7c26a9fb4a2d354c339e2b93fe";
const digest = "be301e1dae3a67278dd3490acd4b8ddca2be4dcc16439acdac6468d57acb5535";
// Bind the separate Poyo.ai run to its exact Standard text contract under the same ceilings.
export const poyoHappyWanDigest =
	"256f077b72ddce80da56b8f4b218f349d0faceb5f9e5c1f9fb57a554e1a4a3ab";
export function happyWanControl() {
	if (happyWanControlKey.provider === "poyo") {
		const row = videoQueueRowFor(happyWanControlKey);
		if (
			row?.contract !== poyoHappyWanDigest ||
			row.save?.seconds !== 45 ||
			row.fixed?.output_format !== "mp4"
		)
			throw new Error("Missing Poyo.ai HappyWan MP4 qualification control.");
		return row;
	}
	const candidate = happyWanCandidateFor(happyWanControlKey);
	if (!candidate) throw new Error("Missing HappyWan Standard qualification candidate.");
	const {
		contract,
		recovery: _mode,
		recoveryNote: _note,
		submitObjects: _objects,
		...measured
	} = candidate;
	// The original control exposed 15 fixed cells and no Adaptive.
	const oldWide = ({ cell: { resolution, ratio } }: (typeof happyWanDimensions)[number]) =>
		resolution === "1080p" && ["4:3", "3:4", "21:9"].includes(ratio);
	const cells = {
		fields: ["resolution", "ratio"],
		offered: happyWanDimensions.filter((f) => !oldWide(f)).map((f) => f.cell),
		held: happyWanDimensions.filter(oldWide).map(({ cell, width, height }) => ({
			cell,
			state: "pending",
			envelope: true,
			reason: `${cell.resolution} × ${cell.ratio} exceeds Gallery's limits at ${width} × ${height} px.`,
		})),
	};
	// Restore the original generation sources and line references. The new
	// dynamic_range option was absent when the SDR control was measured.
	const basis = "7b67eb41dad8ac196ef5518977b68f75c4ee2d6147a73f5e0795283f9b599c5c";
	const accessed = "2026-12-13";
	const measuredLines: Readonly<Record<string, number>> = {
		video_operation: 67,
		aspect_ratio: 84,
		generate_audio: 101,
		image_with_roles: 128,
		reference_images: 132,
		video_with_roles: 136,
		video_list: 136,
		audio_with_roles: 145,
		metadata: 154,
		"metadata.media": 154,
		client_business_id: 158,
		callback_url: 162,
		trace_id: 166,
	};
	const historical = {
		...measured,
		basis,
		catalog: "f8da21172cbde7c3a1edbaccaa8068a2553c25f8722ec09bed25dd24ca06e486",
		page: { sha256: basis, accessed },
		countNote: { ...measured.countNote, page: basis, reviewed: accessed },
		recorded: measured.recorded
			.filter((field) => field.wire !== "dynamic_range")
			.map((field) => ({
				...field,
				line: measuredLines[field.wire],
			})),
		cells,
		fields: measured.fields.map((field) =>
			field.wire === "duration"
				? { wire: "duration", kind: "integer", min: 2, max: 45, preselect: 5 }
				: field.wire === "ratio"
					? { ...field, values: field.values?.filter((value) => value !== "adaptive") }
					: field,
		),
		save: { ...measured.save, quote: "Output video duration in seconds: integer in `[2, 45]`" },
	};
	if (
		createHash("sha256").update(canonicalJson(historical)).digest("hex") !== calibrationDigest ||
		contract !== digest ||
		toapisVideoQueueRowFor(candidate.key)?.contract !== contract
	)
		throw new Error("HappyWan calibration does not match the measured candidate.");
	return candidate;
}
const budgets = {
	verifier: textFrameBudget({ linuxArm64: 76_419_072, linuxX64: 73_437_184 }),
	automaticSave: textFrameBudget({ linuxArm64: 195_960_832, linuxX64: 201_068_544 }),
	videoDelivery: textFrameBudget({ linuxArm64: 142_217_216, linuxX64: 137_977_856 }),
	mixedDelivery: textFrameBudget({ linuxArm64: 926_191_616, linuxX64: 932_143_104 }),
};
if (budgets.verifier > 128 * 1024 * 1024) throw new Error("HappyWan verifier exceeds 128 MiB.");

const clipDigests = new Map([
	["16:9", "f6a9885f57513867b24118dbfd029e956afeccf5cdef6cdd03e24bd3af340d8c"],
	["1:1", "61e94576c399ccbf27a89c1c2083ab0b05caba7749769995986d7e258ddb1138"],
	["9:16", "f7a934e400a59617e6bc2df43f524125452f598b85e25cf8caf18951150fa068"],
	["control", "a7dbfea71d66ad08f73a0211cdd34287bf940f0a6e291eb07b4e9cfeeadcb00a"],
]);
const workloads: Record<Scenario, readonly string[]> = {
	verifier: [...clipDigests.keys()],
	automaticSave: ["control"],
	videoDelivery: ["control"],
	mixedDelivery: ["control"],
};

// A skipped Playwright test or missing verifier clip must fail qualification.
const passed = process.env.SILUET_HAPPYWAN_PASSED;
export function checkHappyWanMeasurements(entries: readonly string[]) {
	const expected = Object.entries(workloads).flatMap(([scenario, kinds]) =>
		kinds.map((kind) => `${scenario}/${kind}`),
	);
	for (const name of expected)
		if (!entries.includes(name)) throw new Error(`Missing HappyWan measurement for ${name}.`);
	if (entries.length !== expected.length)
		throw new Error(`Expected exactly ${expected.length} HappyWan measurements.`);
}

if (import.meta.main) {
	happyWanControl();
	if (!passed) throw new Error("Missing HappyWan qualification results.");
	checkHappyWanMeasurements((await readFile(passed, "utf8")).replace(/\n$/, "").split("\n"));
}

export async function reportHappyWan(
	scenario: Scenario,
	kind: string,
	fixture: Pick<
		Awaited<ReturnType<typeof writeTextFrameClip>>,
		| "width"
		| "height"
		| "fps"
		| "seconds"
		| "bytes"
		| "sha256"
		| "moovBytes"
		| "audioSamples"
		| "videoSamples"
	>,
	peakBytes: number,
	record: object,
) {
	if (!Number.isSafeInteger(peakBytes) || peakBytes <= 0)
		throw new Error("Missing HappyWan maxRSS.");
	const control = kind === "control";
	const mib = 1024 * 1024;
	if (
		!workloads[scenario]?.includes(kind) ||
		fixture.sha256 !== clipDigests.get(kind) ||
		fixture.bytes !== 64 * mib ||
		(control &&
			(fixture.width !== 1920 ||
				fixture.height !== 1080 ||
				fixture.seconds !== 46 ||
				fixture.fps !== 60 ||
				fixture.moovBytes !== 4 * mib ||
				fixture.videoSamples !== 2760 ||
				fixture.audioSamples !== 2317))
	)
		throw new Error("HappyWan measurement fixture missed its required bounds.");

	const budgetBytes = budgets[scenario];
	await report(
		`GALLERY-HAPPYWAN ${JSON.stringify({
			...record,
			runner: runner(),
			commit: process.env.GITHUB_SHA ?? null,
			provider,
			model: happyWanControlKey.model,
			digest: happyWanControl().contract,
			calibrationDigest,
			scenario,
			kind,
			control,
			fixture,
			peakBytes,
			budgetBytes,
			calibrated: true,
		})}`,
	);
	if (peakBytes > budgetBytes)
		throw new Error(`HappyWan ${scenario}/${kind} exceeded the ${budgetBytes}-byte ceiling.`);
	if (passed) await appendFile(passed, `${scenario}/${kind}\n`);
}
