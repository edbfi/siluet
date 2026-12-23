import { appendFile, readFile } from "node:fs/promises";
import {
	c2AutoBudgets,
	c2AutoCalibration,
} from "../../src/lib/server/providers/poyo/c2-calibration";
import { c2Key } from "../../src/lib/server/providers/poyo/c2-qualification";
import type { C2Case, writeC2Measurement } from "../../tests/fixtures/video/c2-measurement";
import { c2ProductionRows } from "../../tests/fixtures/video/c2-qualification";
import { c2Budgets, c2Calibration, c2ClipDigests } from "./c2-calibration";
import { report } from "./measure-video-save";
import { runner, type Scenario } from "./text-frame-measurement";

const workloads: Record<Scenario, readonly C2Case[]> = {
	verifier: ["playable", "maxima", "slices"],
	automaticSave: ["control", "maxima", "slices"],
	videoDelivery: ["control", "maxima"],
	mixedDelivery: ["control", "maxima"],
};

// The verifier and Playwright workers report separately. A skipped case cannot qualify a runner.
const passed = process.env.SILUET_C2_PASSED;

export function checkC2Measurements(entries: readonly string[]) {
	for (const [scenario, kinds] of Object.entries(workloads))
		for (const kind of kinds)
			if (!entries.includes(`${scenario}/${kind}`))
				throw new Error(`Missing C2 measurement for ${scenario}/${kind}.`);
}

if (import.meta.main) {
	if (!passed) throw new Error("Missing C2 qualification results.");
	checkC2Measurements((await readFile(passed, "utf8")).split("\n"));
}

/** Keep the fixed fallback on #259’s ceilings and the expanded row on its own measurements. */
export function c2MeasurementLimits(scenario: Scenario, auto: boolean) {
	const { fixed, qualified } = c2ProductionRows();
	const calibration = auto ? c2AutoCalibration : c2Calibration;
	return {
		heldDigest: calibration.heldDigest,
		fixtureDigest: calibration.fixtureDigest,
		admissionDigest: (auto ? qualified : fixed).contract,
		calibrated: true,
		budgetBytes: (auto ? c2AutoBudgets() : c2Budgets(c2Calibration))[scenario],
	};
}

export async function reportC2(
	scenario: Scenario,
	fixture: Awaited<ReturnType<typeof writeC2Measurement>>,
	peakBytes: number,
	record: object,
) {
	if (!Number.isSafeInteger(peakBytes) || peakBytes <= 0) throw new Error("Missing C2 maxRSS.");
	const seconds = fixture.kind === "playable" ? 30 : 31;
	const frameLength = fixture.kind === "playable" ? 1024 : 960;
	const control = fixture.kind === "control";
	if (
		!workloads[scenario]?.includes(fixture.kind) ||
		fixture.sha256 !== c2ClipDigests[fixture.kind] ||
		fixture.width !== (control ? 1440 : 1920) ||
		fixture.height !== (control ? 1440 : 1080) ||
		fixture.bytes !== 64 * 1024 * 1024 ||
		fixture.moovBytes !== 4 * 1024 * 1024 ||
		fixture.seconds !== seconds ||
		fixture.fps !== 60 ||
		fixture.videoSamples !== seconds * 60 ||
		fixture.audioSamples !== Math.ceil((seconds * 48_000) / frameLength) + 17
	)
		throw new Error("C2 measurement fixture missed its required bounds.");
	const limits = c2MeasurementLimits(scenario, !process.env.SILUET_C2_FIXED_BUILD);
	const { budgetBytes } = limits;
	await report(
		`GALLERY-C2 ${JSON.stringify({
			...record,
			runner: runner(),
			commit: process.env.GITHUB_SHA ?? null,
			model: c2Key.model,
			...limits,
			scenario,
			control,
			fixture,
			peakBytes,
		})}`,
	);
	if (peakBytes > budgetBytes)
		throw new Error(`C2 ${scenario} exceeded the ${budgetBytes}-byte ceiling.`);
	if (passed) await appendFile(passed, `${scenario}/${fixture.kind}\n`);
}
