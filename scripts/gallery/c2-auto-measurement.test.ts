import { expect, test } from "bun:test";
import {
	c2AutoBudgets,
	c2AutoCalibration,
} from "../../src/lib/server/providers/poyo/c2-calibration";
import { c2Admission } from "../../src/lib/server/providers/poyo/c2-qualification";
import { c2Calibration } from "./c2-calibration";
import { c2MeasurementLimits } from "./c2-measurement";

test("C2 Auto enforces its own Linux verifier and matched AVC control ceilings", () => {
	for (const [scenario, mib] of [
		["verifier", 96],
		["automaticSave", 320],
		["videoDelivery", 288],
		["mixedDelivery", 1184],
	] as const) {
		expect(c2MeasurementLimits(scenario, true)).toEqual({
			heldDigest: "5824c497e9aa1d96618bb7005fca717cda4440a2a72bca67b9e9d6c5895c3328",
			fixtureDigest: "9479ab462e7d9088ad8fb596573980a07574601d4d69d395531b9ccbdc3de70c",
			admissionDigest: "d4bf2a2215a6eb18ccb57f43755c2fd3c8ee42d9b80b4df03c2db4e26fdbbb3d",
			calibrated: true,
			budgetBytes: mib * 1024 * 1024,
		});
	}
});

test("C2 Auto rejects any digest from the fixed fallback", () => {
	for (const change of [
		{ heldDigest: c2Calibration.heldDigest },
		{ fixtureDigest: c2Calibration.fixtureDigest },
		{ admissionDigest: c2Admission.digest },
	])
		expect(() => c2AutoBudgets({ ...c2AutoCalibration, ...change })).toThrow(/candidate/);
});
